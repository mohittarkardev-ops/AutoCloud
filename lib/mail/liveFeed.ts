import type { AnyBulkWriteOperation } from 'mongodb'
import clientPromise from '@/lib/mongodb'
import { listMailboxes } from './permissions'
import { getEmailsBatch, isStalwartConfigured, queryEmails, updateEmails } from './stalwart'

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
  recipientAlias?: string
  updatedAt: string
}

export interface LiveFeedCounts {
  all: number
  otp_active: number
  link_received: number
  otp_used: number
  expired: number
}

let lastSyncAt = 0
let inFlightSync: Promise<void> | null = null
let indexesEnsured = false
let lastUsedPurgeAt = 0
let lastExpirySweepAt = 0

async function ensureIndexes() {
  if (indexesEnsured) return
  try {
    const client = await clientPromise
    const col = client.db(DB_NAME).collection(FEED_COLLECTION)
    await Promise.all([
      col.createIndex({ registrationNo: 1 }, { unique: true }),
      col.createIndex({ updatedAt: -1 }),
      col.createIndex({ status: 1, updatedAt: -1 }),
      col.createIndex({ status: 1, otpExpiresAt: 1 }),
      col.createIndex({ status: 1, otpUsedAt: 1 }),
      col.createIndex({ otpExpiresAt: 1 }),
    ])
    indexesEnsured = true
  } catch {
    // ignore index race
  }
}

function extractRegistrationNo(text: string): string | null {
  const m =
    text.match(/Vehicle\s*(?:No\.?|Number)\s*[:\-]?\s*([A-Z]{2}\s*\d{1,2}\s*[A-Z]{1,3}\s*\d{3,4})/i) ||
    text.match(/\b([A-Z]{2}\d{1,2}[A-Z]{1,3}\d{3,4})\b/)
  return m ? m[1].replace(/\s+/g, '').toUpperCase() : null
}

function extractRegistrationFromTo(to?: Array<{ email?: string }>): { reg: string | null; alias: string | null } {
  if (!Array.isArray(to)) return { reg: null, alias: null }
  for (const p of to) {
    const addr = String(p?.email || '').trim().toLowerCase()
    if (!addr.includes('@')) continue
    const local = addr.split('@')[0]
    if (!local || local === 'inbox' || local === 'admin') continue
    const clean = local.includes('+') ? local.split('+').pop() || '' : local.split('.')[0]
    const regMatch = clean.replace(/[^a-z0-9]/gi, '').match(/^([a-z]{2}\d{1,2}[a-z]{1,3}\d{3,4})$/i)
    if (regMatch) {
      return { reg: regMatch[1].toUpperCase(), alias: addr }
    }
    return { reg: null, alias: addr }
  }
  return { reg: null, alias: null }
}

function extractProposalNo(text: string): string | null {
  const m =
    text.match(/Proposal\s*(?:No\.?|Number)?\s*[:\-]?\s*([A-Z]{2}\/\d{2}\/\d{6,12})/i) ||
    text.match(/Proposal\s*(?:No\.?|Number)?\s*[:\-]?\s*(\d{8,12})/i)
  return m ? m[1] : null
}

function extractOtp(text: string): string | null {
  if (/Review Customer Option Form/i.test(text) && !/Use OTP\s+\d{4,8}/i.test(text)) {
    return null
  }
  if (/Complete Payment for Your/i.test(text) && !/one-time password/i.test(text)) {
    return null
  }
  const m =
    text.match(/Use OTP\s+(\d{4,8})/i) ||
    text.match(/(\d{4,8})\s+Valid for/i) ||
    text.match(/(?:one-time password\s*\(OTP\)\s*below\.?|OTP\s*below\.?)\s+(\d{4,8})\b/i) ||
    text.match(/\b(\d{4,8})\b\s+Your OTP is valid/i) ||
    text.match(/(?:Your|the)\s+(?:OTP|One[- ]Time Password|verification code)\s*(?:is|:)\s*(\d{4,8})/i)
  return m ? m[1] : null
}

function extractFormLink(text: string, html: string): string | null {
  const combined = `${html}\n${text}`
  if (/Use OTP\s+\d{4,8}/i.test(combined) && !/ilgi\.co\/ICICIL\//i.test(combined)) {
    return null
  }
  if (/OTP to confirm your consent/i.test(combined) && !/taig\.in/i.test(combined)) {
    return null
  }

  if (html) {
    const anchorRe = /<a\b[^>]*\bhref\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi
    for (const m of html.matchAll(anchorRe)) {
      const href = m[1].replace(/&amp;/g, '&').trim()
      const innerText = m[2].replace(/<[^>]+>/g, '').replace(/&nbsp;/gi, ' ').trim()
      if (/7738282666|whatsapp|www\.icicilombard\.com|customersupport|1800\s*2666|unsubscribe|privacy\s*policy|www\.tataaig\.com/i.test(innerText)) {
        continue
      }
      if (
        /ilgi\.co\/ICICIL\//i.test(innerText) ||
        /ilgi\.co\/ICICIL\//i.test(href) ||
        /^Pay\s*Now$/i.test(innerText) ||
        /taig\.in(?:%2F|\/)TAGINS/i.test(href) ||
        /sellmotor\.tataaig\.com/i.test(href)
      ) {
        return href
      }
    }
  }

  const urls = (combined.match(/https?:\/\/[^\s"'<>)\]]+/gi) || []).map((u) =>
    u.replace(/&amp;/g, '&')
  )
  return (
    urls.find((u) => /ilgi\.co\/ICICIL/i.test(u)) ||
    urls.find((u) => /nysa\.icicilombard\.com/i.test(u)) ||
    urls.find((u) => /taig\.in(?:%2F|\/)TAGINS/i.test(u)) ||
    urls.find((u) => /sellmotor\.tataaig\.com/i.test(u)) ||
    null
  )
}

/**
 * High-throughput sync: batches JMAP Email/get (1 call per 100 emails) and MongoDB bulkWrite.
 */
export async function syncLiveFeedFromStalwart(force = false): Promise<void> {
  if (!isStalwartConfigured()) return
  const now = Date.now()
  const minCooldown = force ? 3000 : 10_000
  if (now - lastSyncAt < minCooldown) return
  if (inFlightSync) return inFlightSync

  inFlightSync = (async () => {
    try {
      lastSyncAt = Date.now()
      await ensureIndexes()
      const client = await clientPromise
      const db = client.db(DB_NAME)

      const stateDoc = await db.collection(META_COLLECTION).findOne({ key: 'live_feed_sync_v3' })
      const seenIds = new Set<string>(Array.isArray(stateDoc?.seenIds) ? stateDoc.seenIds : [])

      const mailboxes = (await listMailboxes()).filter((m) => m.active)
      if (mailboxes.length === 0) return

      const results = await Promise.all(
        mailboxes.map((mb) =>
          queryEmails(mb, { allNonTrash: true, limit: 25, includeCounts: false }).catch(() => ({
            emails: [] as Array<{ id: string; mailboxId: string }>,
          }))
        )
      )

      // Group unseen email IDs by mailbox so each mailbox fetches in a single batch Email/get
      const byMailbox = new Map<string, string[]>()
      for (const item of results.flatMap((r) => r.emails)) {
        const key = `${item.mailboxId}:${item.id}`
        if (seenIds.has(key)) continue
        const list = byMailbox.get(item.mailboxId) || []
        list.push(item.id)
        byMailbox.set(item.mailboxId, list)
      }

      if (byMailbox.size === 0) return

      const bulkOps: AnyBulkWriteOperation[] = []

      for (const [mbId, ids] of byMailbox.entries()) {
        const mb = mailboxes.find((m) => m.id === mbId)
        if (!mb) continue
        const details = await getEmailsBatch(mb, ids)
        // Sort oldest -> newest so newer OTP/link overwrites older ones in bulkWrite
        details.sort((a, b) => new Date(a.receivedAt).getTime() - new Date(b.receivedAt).getTime())

        for (const detail of details) {
          seenIds.add(`${mbId}:${detail.id}`)
          const rawBody = detail.textBody || detail.htmlBody || ''
          const plain = `${detail.subject}\n${rawBody.replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/gi, ' ')}`
          const fromTo = extractRegistrationFromTo(detail.to)
          const reg = extractRegistrationNo(plain) || fromTo.reg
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
          if (fromTo.alias) setFields.recipientAlias = fromTo.alias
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
              setFields.purgedAt = null
              setFields.status = 'otp_active'
            }
          }

          bulkOps.push({
            updateOne: {
              filter: { registrationNo: reg },
              update: {
                $set: setFields,
                $addToSet: { stalwartRefs: `${mbId}:${detail.id}` },
                $setOnInsert: { createdAt: new Date() },
              },
              upsert: true,
            },
          })
        }
      }

      if (bulkOps.length > 0) {
        await db.collection(FEED_COLLECTION).bulkWrite(bulkOps, { ordered: false })
      }

      const trimmedSeen = Array.from(seenIds).slice(-1000)
      await db.collection(META_COLLECTION).updateOne(
        { key: 'live_feed_sync_v3' },
        { $set: { key: 'live_feed_sync_v3', seenIds: trimmedSeen, updatedAt: new Date() } },
        { upsert: true }
      )

      // Auto-purge emails whose OTP was used >= 5 minutes ago (debounced every 60s)
      if (Date.now() - lastUsedPurgeAt >= 60_000) {
        lastUsedPurgeAt = Date.now()
        purgeUsedOtpEmails(5).catch(() => {})
      }
    } finally {
      inFlightSync = null
    }
  })()

  return inFlightSync
}

function mapFeedDoc(d: Record<string, unknown>, nowMs: number): LiveFeedRow {
  const hasActiveOtp =
    d.status !== 'otp_used' &&
    Boolean(d.otp && d.otpExpiresAt && new Date(String(d.otpExpiresAt)).getTime() > nowMs)
  let status: LiveFeedStatus = (d.status as LiveFeedStatus) || 'link_received'
  if (d.status === 'otp_used') status = 'otp_used'
  else if (hasActiveOtp) status = 'otp_active'
  else if (d.link) status = 'link_received'
  else status = 'expired'

  return {
    id: String(d._id || ''),
    registrationNo: String(d.registrationNo || ''),
    proposalNo: d.proposalNo ? String(d.proposalNo) : undefined,
    link: d.link ? String(d.link) : undefined,
    linkReceivedAt: d.linkReceivedAt ? new Date(String(d.linkReceivedAt)).toISOString() : undefined,
    otp: hasActiveOtp ? String(d.otp) : null,
    otpReceivedAt: d.otpReceivedAt ? new Date(String(d.otpReceivedAt)).toISOString() : null,
    otpExpiresAt: hasActiveOtp && d.otpExpiresAt ? new Date(String(d.otpExpiresAt)).toISOString() : null,
    otpUsedAt: d.otpUsedAt ? new Date(String(d.otpUsedAt)).toISOString() : null,
    status,
    subject: d.subject ? String(d.subject) : undefined,
    updatedAt: d.updatedAt ? new Date(String(d.updatedAt)).toISOString() : new Date().toISOString(),
  }
}

/**
 * O(1) indexed lookup by registrationNo for high-throughput worker /lookup calls.
 */
export async function getLiveFeedRowByReg(registrationNo: string): Promise<LiveFeedRow | null> {
  const reg = registrationNo.trim().toUpperCase()
  if (!reg) return null
  await ensureIndexes()
  const client = await clientPromise
  const doc = await client.db(DB_NAME).collection(FEED_COLLECTION).findOne({ registrationNo: reg })
  return doc ? mapFeedDoc(doc as Record<string, unknown>, Date.now()) : null
}

export async function getLiveFeedRows(
  search?: string,
  opts?: { status?: string; page?: number; limit?: number }
): Promise<LiveFeedRow[]> {
  const { rows } = await getLiveFeedPage({
    search,
    status: opts?.status,
    page: opts?.page ?? 1,
    limit: opts?.limit ?? 100,
  })
  return rows
}

/**
 * Permanently deletes Stalwart emails for rows whose OTP was used >= olderThanMinutes ago.
 */
export async function purgeUsedOtpEmails(
  olderThanMinutes = 5
): Promise<{ purgedRows: number; purgedEmails: number }> {
  if (!isStalwartConfigured()) return { purgedRows: 0, purgedEmails: 0 }
  await ensureIndexes()
  const client = await clientPromise
  const col = client.db(DB_NAME).collection(FEED_COLLECTION)
  const cutoff = new Date(Date.now() - Math.max(1, olderThanMinutes) * 60 * 1000)

  const docs = await col
    .find({
      status: 'otp_used',
      otpUsedAt: { $lte: cutoff },
      stalwartRefs: { $exists: true, $ne: [] },
    })
    .limit(500)
    .toArray()

  let purgedEmails = 0
  if (docs.length > 0) {
    const byMailbox = new Map<string, string[]>()
    for (const d of docs) {
      const refs = Array.isArray(d.stalwartRefs) ? (d.stalwartRefs as string[]) : []
      for (const ref of refs) {
        const idx = ref.indexOf(':')
        if (idx <= 0) continue
        const mbId = ref.slice(0, idx)
        const emailId = ref.slice(idx + 1)
        if (!emailId) continue
        const arr = byMailbox.get(mbId) || []
        arr.push(emailId)
        byMailbox.set(mbId, arr)
      }
    }

    const mailboxes = await listMailboxes()
    const succeededMbIds = new Set<string>()
    for (const [mbId, ids] of byMailbox.entries()) {
      const mb = mailboxes.find((m) => m.id === mbId)
      if (!mb || ids.length === 0) {
        succeededMbIds.add(mbId)
        continue
      }
      try {
        const uniqueIds = Array.from(new Set(ids))
        await updateEmails(mb, uniqueIds, 'destroy')
        purgedEmails += uniqueIds.length
        succeededMbIds.add(mbId)
      } catch (err) {
        console.error(`purgeUsedOtpEmails failed for mailbox ${mb.address}:`, err)
      }
    }

    const docIds = docs
      .filter((d) => {
        const refs = Array.isArray(d.stalwartRefs) ? (d.stalwartRefs as string[]) : []
        return refs.every((r) => succeededMbIds.has(r.slice(0, r.indexOf(':'))))
      })
      .map((d) => d._id)
    if (docIds.length > 0) {
      await col.updateMany(
        { _id: { $in: docIds } },
        { $set: { stalwartRefs: [], purgedAt: new Date() } }
      )
    }
  }

  // Always prune live_otp_feed records older than 24 hours even when docs.length === 0
  const staleFeedCutoff = new Date(Date.now() - 24 * 60 * 60 * 1000)
  await col.deleteMany({
    updatedAt: { $lt: staleFeedCutoff },
  })

  return { purgedRows: docs.length, purgedEmails }
}

export async function getLiveFeedPage(params: {
  search?: string
  status?: string
  page?: number
  limit?: number
}): Promise<{ rows: LiveFeedRow[]; total: number; counts: LiveFeedCounts }> {
  await ensureIndexes()
  const client = await clientPromise
  const db = client.db(DB_NAME)
  const col = db.collection(FEED_COLLECTION)
  const now = new Date()

  // Sweep expired OTPs at most once every 15s (read path already validates otpExpiresAt > now)
  if (now.getTime() - lastExpirySweepAt >= 15_000) {
    lastExpirySweepAt = now.getTime()
    await col.updateMany(
      { otpExpiresAt: { $lte: now }, otp: { $ne: null } },
      [
        {
          $set: {
            otp: null,
            otpExpiresAt: null,
            status: {
              $cond: [
                { $eq: ['$status', 'otp_used'] },
                'otp_used',
                { $cond: [{ $ifNull: ['$link', false] }, 'link_received', 'expired'] },
              ],
            },
          },
        },
      ]
    )
  }

  const baseFilter: Record<string, unknown> = {}
  if (params.search?.trim()) {
    const q = params.search.trim()
    baseFilter.$or = [
      { registrationNo: { $regex: q.toUpperCase(), $options: 'i' } },
      { proposalNo: { $regex: q, $options: 'i' } },
    ]
  }

  const queryFilter: Record<string, unknown> = { ...baseFilter }
  if (params.status && params.status !== 'all') {
    queryFilter.status = params.status
  }

  const page = Math.max(1, params.page ?? 1)
  const limit = Math.min(200, Math.max(10, params.limit ?? 50))
  const skip = (page - 1) * limit

  const pipeline: Record<string, unknown>[] = []
  if (Object.keys(baseFilter).length > 0) pipeline.push({ $match: baseFilter })
  pipeline.push({
    $group: {
      _id: {
        $cond: [
          {
            $and: [
              { $eq: ['$status', 'otp_active'] },
              { $lte: ['$otpExpiresAt', now] },
            ],
          },
          { $cond: [{ $ifNull: ['$link', false] }, 'link_received', 'expired'] },
          '$status',
        ],
      },
      count: { $sum: 1 },
    },
  })

  const [docs, grouped] = await Promise.all([
    col.find(queryFilter).sort({ updatedAt: -1 }).skip(skip).limit(limit).toArray(),
    col.aggregate<{ _id: string; count: number }>(pipeline).toArray(),
  ])

  const counts: LiveFeedCounts = {
    all: 0,
    otp_active: 0,
    link_received: 0,
    otp_used: 0,
    expired: 0,
  }
  for (const g of grouped) {
    const c = Number(g.count || 0)
    counts.all += c
    if (g._id === 'otp_active') counts.otp_active += c
    else if (g._id === 'link_received') counts.link_received += c
    else if (g._id === 'otp_used') counts.otp_used += c
    else if (g._id === 'expired') counts.expired += c
  }
  const total =
    !params.status || params.status === 'all'
      ? counts.all
      : counts[params.status as keyof LiveFeedCounts] ?? 0

  const rows: LiveFeedRow[] = docs.map((d) => mapFeedDoc(d as Record<string, unknown>, now.getTime()))
  return { rows, total, counts }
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

  await ensureIndexes()
  const client = await clientPromise
  const db = client.db(DB_NAME)
  await db.collection(FEED_COLLECTION).updateOne(
    { registrationNo: reg },
    { $set: setFields, $setOnInsert: { createdAt: new Date() } },
    { upsert: true }
  )

  return { ingested: true, registrationNo: reg, hasOtp: Boolean(otp), hasLink: Boolean(link) }
}

export async function markOtpUsed(registrationNo: string, stalwartRef?: string): Promise<void> {
  if (!registrationNo) return
  const reg = registrationNo.trim().toUpperCase()
  const client = await clientPromise
  const db = client.db(DB_NAME)
  const update: Record<string, unknown> = {
    $set: {
      registrationNo: reg,
      status: 'otp_used',
      otp: null,
      otpExpiresAt: null,
      otpUsedAt: new Date(),
      updatedAt: new Date(),
    },
    $setOnInsert: { createdAt: new Date() },
  }
  if (stalwartRef) {
    update.$addToSet = { stalwartRefs: stalwartRef }
  }
  await db.collection(FEED_COLLECTION).updateOne(
    { registrationNo: reg },
    update,
    { upsert: true }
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

export async function clearLiveFeedRows(mode: 'used' | 'all'): Promise<number> {
  const client = await clientPromise
  const db = client.db(DB_NAME)
  const filter = mode === 'used' ? { status: 'otp_used' } : {}
  const res = await db.collection(FEED_COLLECTION).deleteMany(filter)
  return res.deletedCount
}
