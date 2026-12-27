import clientPromise from '@/lib/mongodb'
import { listMailboxes } from './permissions'
import { getEmailById, isStalwartConfigured, queryEmails } from './stalwart'

const DB_NAME = 'automation_db'
const FEED_COLLECTION = 'live_otp_feed'
const META_COLLECTION = 'email_settings'
const OTP_TTL_MS = 60 * 1000

export type LiveFeedStatus = 'link_received' | 'otp_active' | 'otp_used' | 'expired'

export interface LiveFeedRow {
  id: string
  registrationNo: string
  proposalNo?: string
  link?: string
  linkReceivedAt?: string
  otp?: string | null
  otpReceivedAt?: string | null
  otpExpiresAt?: string | null
  otpUsedAt?: string | null
  status: LiveFeedStatus
  subject?: string
  updatedAt: string
}

let lastSyncAt = 0
let inFlightSync: Promise<void> | null = null

function extractRegistrationNo(text: string): string | null {
  const m =
    text.match(/Vehicle\s*(?:No\.?|Number)\s*[:\-]?\s*([A-Z]{2}\s*\d{1,2}\s*[A-Z]{1,3}\s*\d{3,4})/i) ||
    text.match(/\b([A-Z]{2}\d{1,2}[A-Z]{1,3}\d{3,4})\b/)
  return m ? m[1].replace(/\s+/g, '').toUpperCase() : null
}

function extractProposalNo(text: string): string | null {
  const m = text.match(/Proposal\s*(?:No\.?|Number)?\s*[:\-]?\s*(\d{8,12})/i)
  return m ? m[1] : null
}

function extractOtp(text: string): string | null {
  if (/Review Customer Option Form/i.test(text) && !/Use OTP\s+\d{4,8}/i.test(text)) {
    return null
  }
  const m =
    text.match(/Use OTP\s+(\d{4,8})/i) ||
    text.match(/(\d{4,8})\s*[\r\n]+\s*Valid for/i) ||
    text.match(/(?:Your|the)\s+(?:OTP|One[- ]Time Password|verification code)\s*(?:is|:)\s*(\d{4,8})/i)
  return m ? m[1] : null
}

function extractFormLink(text: string, html: string): string | null {
  const combined = `${html}\n${text}`
  if (/Use OTP\s+\d{4,8}/i.test(combined) && !/ilgi\.co\/ICICIL\//i.test(combined)) {
    return null
  }

  // 1. Prefer the exact <a href="..."> whose visible text contains ilgi.co/ICICIL/
  if (html) {
    const anchorRe = /<a\b[^>]*\bhref\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi
    for (const m of html.matchAll(anchorRe)) {
      const href = m[1].replace(/&amp;/g, '&').trim()
      const innerText = m[2].replace(/<[^>]+>/g, '').replace(/&nbsp;/gi, ' ').trim()
      if (/7738282666|whatsapp|www\.icicilombard\.com|customersupport|1800\s*2666/i.test(innerText)) {
        continue
      }
      if (/ilgi\.co\/ICICIL\//i.test(innerText) || /ilgi\.co\/ICICIL\//i.test(href)) {
        return href
      }
    }
  }

  // 2. Fallback to ilgi.co/ICICIL/ or nysa.icicilombard.com only (never generic delivery.icicilombard.com)
  const urls = (combined.match(/https?:\/\/[^\s"'<>)\]]+/gi) || []).map((u) =>
    u.replace(/&amp;/g, '&')
  )
  return (
    urls.find((u) => /ilgi\.co\/ICICIL/i.test(u)) ||
    urls.find((u) => /nysa\.icicilombard\.com/i.test(u)) ||
    null
  )
}

/**
 * Syncs only newly arrived emails from Stalwart into MongoDB `live_otp_feed`.
 * Debounced (min 1.5s between syncs) so multiple clients/tabs don't overload Stalwart.
 */
export async function syncLiveFeedFromStalwart(force = false): Promise<void> {
  if (!isStalwartConfigured()) return
  const now = Date.now()
  if (!force && now - lastSyncAt < 1500) return
  if (inFlightSync) return inFlightSync

  inFlightSync = (async () => {
    try {
      lastSyncAt = Date.now()
      const client = await clientPromise
      const db = client.db(DB_NAME)

      const stateDoc = await db.collection(META_COLLECTION).findOne({ key: 'live_feed_sync_v3' })
      const seenIds = new Set<string>(Array.isArray(stateDoc?.seenIds) ? stateDoc.seenIds : [])

      const mailboxes = (await listMailboxes()).filter((m) => m.active)
      if (mailboxes.length === 0) return

      const results = await Promise.all(
        mailboxes.map((mb) =>
          queryEmails(mb, { allNonTrash: true, limit: 100, includeCounts: false })
        )
      )

      const newItems = results
        .flatMap((r) => r.emails)
        .filter((e) => !seenIds.has(`${e.mailboxId}:${e.id}`))
        .sort((a, b) => new Date(a.receivedAt).getTime() - new Date(b.receivedAt).getTime())

      if (newItems.length === 0) return

      for (const item of newItems) {
        const mb = mailboxes.find((m) => m.id === item.mailboxId)
        if (!mb) continue
        const detail = await getEmailById(mb, item.id)
        seenIds.add(`${item.mailboxId}:${item.id}`)
        if (!detail) continue

        const plain = `${detail.subject}\n${detail.textBody || detail.htmlBody.replace(/<[^>]+>/g, ' ')}`
        const reg = extractRegistrationNo(plain)
        if (!reg) continue

        const proposalNo = extractProposalNo(plain)
        const otp = extractOtp(plain)
        const link = extractFormLink(detail.textBody, detail.htmlBody)
        const receivedDate = detail.receivedAt ? new Date(detail.receivedAt) : new Date()

        const setFields: Record<string, unknown> = {
          registrationNo: reg,
          subject: detail.subject,
          updatedAt: new Date(),
        }
        if (proposalNo) setFields.proposalNo = proposalNo
        if (link) {
          setFields.link = link
          setFields.linkReceivedAt = receivedDate
          if (!otp) setFields.status = 'link_received'
        }
        if (otp) {
          const expiresAt = new Date(receivedDate.getTime() + OTP_TTL_MS)
          if (expiresAt.getTime() > Date.now()) {
            setFields.otp = otp
            setFields.otpReceivedAt = receivedDate
            setFields.otpExpiresAt = expiresAt
            setFields.otpUsedAt = null
            setFields.status = 'otp_active'
          }
        }

        await db.collection(FEED_COLLECTION).updateOne(
          { registrationNo: reg },
          { $set: setFields, $setOnInsert: { createdAt: new Date() } },
          { upsert: true }
        )
      }

      // Keep the most recent 300 seen IDs to avoid unbounded growth
      const trimmedSeen = Array.from(seenIds).slice(-300)
      await db.collection(META_COLLECTION).updateOne(
        { key: 'live_feed_sync_v3' },
        { $set: { key: 'live_feed_sync_v3', seenIds: trimmedSeen, updatedAt: new Date() } },
        { upsert: true }
      )
    } finally {
      inFlightSync = null
    }
  })()

  return inFlightSync
}

/**
 * Clears any expired OTPs (>60s old) and returns the live feed sorted by most recent update.
 */
export async function getLiveFeedRows(search?: string): Promise<LiveFeedRow[]> {
  const client = await clientPromise
  const db = client.db(DB_NAME)
  const now = new Date()

  // Expire OTPs whose 60-second window has elapsed
  await db.collection(FEED_COLLECTION).updateMany(
    { otpExpiresAt: { $lte: now }, otp: { $ne: null } },
    [
      {
        $set: {
          otp: null,
          otpExpiresAt: null,
          status: {
            $cond: [{ $eq: ['$status', 'otp_used'] }, 'otp_used', { $cond: [{ $ifNull: ['$link', false] }, 'link_received', 'expired'] }],
          },
        },
      },
    ]
  )

  const filter: Record<string, unknown> = {}
  if (search?.trim()) {
    filter.registrationNo = { $regex: search.trim().toUpperCase(), $options: 'i' }
  }

  const docs = await db
    .collection(FEED_COLLECTION)
    .find(filter)
    .sort({ updatedAt: -1 })
    .limit(100)
    .toArray()

  return docs.map((d) => {
    const hasActiveOtp = Boolean(d.otp && d.otpExpiresAt && new Date(d.otpExpiresAt).getTime() > now.getTime())
    let status: LiveFeedStatus = (d.status as LiveFeedStatus) || 'link_received'
    if (d.status === 'otp_used') status = 'otp_used'
    else if (hasActiveOtp) status = 'otp_active'
    else if (d.link) status = 'link_received'
    else status = 'expired'

    return {
      id: d._id.toString(),
      registrationNo: String(d.registrationNo || ''),
      proposalNo: d.proposalNo ? String(d.proposalNo) : undefined,
      link: d.link ? String(d.link) : undefined,
      linkReceivedAt: d.linkReceivedAt ? new Date(d.linkReceivedAt).toISOString() : undefined,
      otp: hasActiveOtp ? String(d.otp) : null,
      otpReceivedAt: d.otpReceivedAt ? new Date(d.otpReceivedAt).toISOString() : null,
      otpExpiresAt: hasActiveOtp && d.otpExpiresAt ? new Date(d.otpExpiresAt).toISOString() : null,
      otpUsedAt: d.otpUsedAt ? new Date(d.otpUsedAt).toISOString() : null,
      status,
      subject: d.subject ? String(d.subject) : undefined,
      updatedAt: d.updatedAt ? new Date(d.updatedAt).toISOString() : new Date().toISOString(),
    }
  })
}

export async function ingestWebhookEmail(input: {
  subject?: string
  text?: string
  html?: string
  receivedAt?: string
}): Promise<{ ingested: boolean; registrationNo?: string; hasOtp?: boolean; hasLink?: boolean }> {
  const subject = String(input.subject || '')
  const text = String(input.text || '')
  const html = String(input.html || '')
  const plain = `${subject}\n${text || html.replace(/<[^>]+>/g, ' ')}`

  const reg = extractRegistrationNo(plain)
  if (!reg) return { ingested: false }

  const proposalNo = extractProposalNo(plain)
  const otp = extractOtp(plain)
  const link = extractFormLink(text, html)
  const receivedDate = input.receivedAt ? new Date(input.receivedAt) : new Date()

  const setFields: Record<string, unknown> = {
    registrationNo: reg,
    subject,
    updatedAt: new Date(),
  }
  if (proposalNo) setFields.proposalNo = proposalNo
  if (link) {
    setFields.link = link
    setFields.linkReceivedAt = receivedDate
    if (!otp) setFields.status = 'link_received'
  }
  if (otp) {
    setFields.otp = otp
    setFields.otpReceivedAt = receivedDate
    setFields.otpExpiresAt = new Date(receivedDate.getTime() + OTP_TTL_MS)
    setFields.otpUsedAt = null
    setFields.status = 'otp_active'
  }

  const client = await clientPromise
  const db = client.db(DB_NAME)
  await db.collection(FEED_COLLECTION).updateOne(
    { registrationNo: reg },
    { $set: setFields, $setOnInsert: { createdAt: new Date() } },
    { upsert: true }
  )

  return { ingested: true, registrationNo: reg, hasOtp: Boolean(otp), hasLink: Boolean(link) }
}

export async function markOtpUsed(registrationNo: string): Promise<void> {
  if (!registrationNo) return
  const client = await clientPromise
  const db = client.db(DB_NAME)
  await db.collection(FEED_COLLECTION).updateOne(
    { registrationNo: registrationNo.trim().toUpperCase() },
    { $set: { status: 'otp_used', otpUsedAt: new Date(), updatedAt: new Date() } }
  )
}

export async function deleteLiveFeedRow(registrationNo: string): Promise<boolean> {
  const client = await clientPromise
  const db = client.db(DB_NAME)
  const res = await db.collection(FEED_COLLECTION).deleteOne({
    registrationNo: registrationNo.trim().toUpperCase(),
  })
  return res.deletedCount > 0
}
