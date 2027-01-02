import { NextResponse } from 'next/server'
import clientPromise from '@/lib/mongodb'
import { getLiveFeedRowByReg, markOtpUsed } from '@/lib/mail/liveFeed'
import { listMailboxes, requireEmailSession } from '@/lib/mail/permissions'
import {
  getEmailForLookup,
  getRecentMailboxHeadersDetailed,
  isStalwartConfigured,
  queryEmails,
  type RecentHeadersResult,
} from '@/lib/mail/stalwart'

function extractOtp(text: string, customRegex?: string): string | null {
  if (customRegex) {
    const re = new RegExp(customRegex, 'i')
    const m = text.match(re)
    return m?.[1] || m?.[0] || null
  }
  // Never extract an OTP from a "Review Customer Option Form" or "Complete Payment" email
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
  return m?.[1] || null
}

function matchesLinkContains(url: string, linkContains?: string): boolean {
  if (!linkContains || !linkContains.trim()) return true
  const lower = url.toLowerCase()
  const tokens = linkContains
    .split(',')
    .map((t) => t.trim().toLowerCase())
    .filter(Boolean)
  return tokens.length === 0 || tokens.some((t) => lower.includes(t))
}

function extractLink(text: string, html: string, linkContains?: string, customRegex?: string): string | null {
  const combined = `${html}\n${text}`
  if (customRegex) {
    const m = combined.match(new RegExp(customRegex, 'i'))
    return (m?.[1] || m?.[0] || '').replace(/&amp;/g, '&') || null
  }

  // Skip OTP-only emails when looking for a proposal/payment link
  if (/Use OTP\s+\d{4,8}/i.test(combined) && !/ilgi\.co\/ICICIL\//i.test(combined)) {
    return null
  }
  if (/OTP to confirm your consent/i.test(combined) && !/taig\.in/i.test(combined)) {
    return null
  }

  const isExcludedAnchor = (innerText: string) =>
    /7738282666|whatsapp|www\.icicilombard\.com|customersupport|1800\s*2666|unsubscribe|privacy\s*policy|www\.tataaig\.com/i.test(innerText)

  // 1. Prefer exact proposal/payment anchors (ICICI ilgi.co or TATA AIG Pay Now / taig.in)
  if (html) {
    const anchorRe = /<a\b[^>]*\bhref\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi
    for (const m of html.matchAll(anchorRe)) {
      const href = m[1].replace(/&amp;/g, '&').trim()
      const innerText = m[2].replace(/<[^>]+>/g, '').replace(/&nbsp;/gi, ' ').trim()
      if (isExcludedAnchor(innerText)) continue
      if (
        /ilgi\.co\/ICICIL\//i.test(innerText) ||
        /ilgi\.co\/ICICIL\//i.test(href) ||
        /^Pay\s*Now$/i.test(innerText) ||
        /taig\.in(?:%2F|\/)TAGINS/i.test(href) ||
        /sellmotor\.tataaig\.com/i.test(href)
      ) {
        if (!linkContains || matchesLinkContains(href, linkContains)) {
          return href
        }
      }
    }
  }

  const urls = (combined.match(/https?:\/\/[^\s"'<>)\]]+/gi) || []).map((u) =>
    u.replace(/&amp;/g, '&')
  )
  const direct =
    urls.find((u) => /ilgi\.co\/ICICIL\//i.test(u)) ||
    urls.find((u) => /taig\.in(?:%2F|\/)TAGINS/i.test(u)) ||
    urls.find((u) => /sellmotor\.tataaig\.com/i.test(u))
  if (direct && matchesLinkContains(direct, linkContains)) {
    return direct
  }

  // Never fall back to generic delivery.icicilombard.com (could be WhatsApp/website footer)
  if (linkContains && !/delivery\.icicilombard\.com/i.test(linkContains)) {
    const match = urls.find((u) => matchesLinkContains(u, linkContains))
    if (match) return match
  }
  return null
}

const deviceAuthCache = new Map<string, { approved: boolean; expiresAt: number }>()

async function authorizeRequest(req: Request, body?: Record<string, unknown>): Promise<boolean> {
  const authErr = await requireEmailSession()
  if (!authErr) return true

  const hardwareId = String(
    body?.hardwareId || req.headers.get('x-hardware-id') || ''
  ).trim()
  if (!hardwareId) return false

  const cached = deviceAuthCache.get(hardwareId)
  if (cached && Date.now() < cached.expiresAt) {
    return cached.approved
  }

  try {
    const client = await clientPromise
    const db = client.db('automation_db')
    const device = await db.collection('devices').findOne({
      hardwareId,
      status: 'approved',
    })
    const approved = Boolean(device)
    deviceAuthCache.set(hardwareId, {
      approved,
      expiresAt: Date.now() + (approved ? 60_000 : 5_000),
    })
    return approved
  } catch {
    return false
  }
}

async function handleLookup(req: Request, params: {
  query: string
  extract: 'otp' | 'link' | 'text'
  mailboxId?: string
  linkContains?: string
  regex?: string
  after?: string
}) {
  if (!isStalwartConfigured()) {
    return NextResponse.json(
      { success: false, message: 'Stalwart is not configured' },
      { status: 503 }
    )
  }

  // Fast path: 1ms MongoDB index check (for webhook-ingested mails) — NO heavy bulk Stalwart sync
  const regMatch = params.query.match(/\b([A-Z]{2}\d{1,2}[A-Z]{1,3}\d{3,4})\b/i)
  if (regMatch && !params.regex && (params.extract === 'otp' || params.extract === 'link')) {
    try {
      const row = await getLiveFeedRowByReg(regMatch[1])
      if (row) {
        const afterMs = params.after ? new Date(params.after).getTime() : 0
        if (params.extract === 'otp' && row.otp && row.otpExpiresAt) {
          const otpRecMs = row.otpReceivedAt ? new Date(row.otpReceivedAt).getTime() : 0
          if (new Date(row.otpExpiresAt).getTime() > Date.now() && (!afterMs || otpRecMs >= afterMs)) {
            markOtpUsed(row.registrationNo).catch(() => {})
            return NextResponse.json({
              success: true,
              found: true,
              value: row.otp,
              subject: row.subject || '',
              receivedAt: row.otpReceivedAt,
            })
          }
        }
        if (params.extract === 'link' && row.link) {
          const linkRecMs = row.linkReceivedAt ? new Date(row.linkReceivedAt).getTime() : 0
          if (
            (!afterMs || linkRecMs >= afterMs) &&
            matchesLinkContains(row.link, params.linkContains)
          ) {
            return NextResponse.json({
              success: true,
              found: true,
              value: row.link,
              subject: row.subject || '',
              receivedAt: row.linkReceivedAt,
            })
          }
        }
      }
    } catch {
      // Fall through to direct JMAP query
    }
  }

  const mailboxes = (await listMailboxes()).filter((m) => m.active)
  const selected =
    params.mailboxId && params.mailboxId !== 'all'
      ? mailboxes.filter((m) => m.id === params.mailboxId)
      : mailboxes

  if (selected.length === 0) {
    return NextResponse.json({ success: true, found: false, message: 'No active mailboxes' })
  }

  const afterMs = params.after ? new Date(params.after).getTime() : 0

  // Helper to evaluate a candidate summary/header item (quick OTP from subject/preview, or full Email/get)
  const tryMatchCandidate = async (item: {
    id: string
    mailboxId: string
    subject: string
    preview: string
    receivedAt: string
  }) => {
    const mb = selected.find((m) => m.id === item.mailboxId)
    if (!mb) return null

    const subjLower = (item.subject || '').toLowerCase()
    if (
      (params.extract === 'otp' || params.extract === 'link') &&
      !params.regex &&
      (subjLower.includes('policy no') || subjLower.includes('gic policy'))
    ) {
      return null
    }
    if (params.extract === 'otp' && !params.regex) {
      const quickOtp = extractOtp(`${item.subject}\n${item.preview || ''}`)
      if (quickOtp) {
        if (regMatch) markOtpUsed(regMatch[1], `${mb.id}:${item.id}`).catch(() => {})
        return NextResponse.json({
          success: true,
          found: true,
          value: quickOtp,
          emailId: item.id,
          subject: item.subject,
          receivedAt: item.receivedAt,
        })
      }
      // Never fetch full body of link/payment emails while polling for OTP
      if (
        (subjLower.includes('review customer option form') && !/use otp\s+\d{4,8}/i.test(item.subject)) ||
        (subjLower.includes('complete payment for your') && !subjLower.includes('one-time password'))
      ) {
        return null
      }
    }
    if (
      params.extract === 'link' &&
      !params.regex &&
      (/use otp\s+\d{4,8}/i.test(item.subject) || subjLower.includes('otp to confirm your consent'))
    ) {
      return null
    }

    const detail = await getEmailForLookup(mb, item.id)
    if (!detail) return null

    const rawBody = detail.textBody || detail.htmlBody || ''
    const plain = `${detail.subject}\n${rawBody.replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/gi, ' ')}`

    if (params.extract === 'otp') {
      const otp = extractOtp(plain, params.regex)
      if (otp) {
        if (regMatch) markOtpUsed(regMatch[1], `${mb.id}:${detail.id}`).catch(() => {})
        return NextResponse.json({
          success: true,
          found: true,
          value: otp,
          emailId: detail.id,
          subject: detail.subject,
          receivedAt: detail.receivedAt,
        })
      }
    } else if (params.extract === 'link') {
      const link = extractLink(detail.textBody, detail.htmlBody, params.linkContains, params.regex)
      if (link) {
        return NextResponse.json({
          success: true,
          found: true,
          value: link,
          emailId: detail.id,
          subject: detail.subject,
          receivedAt: detail.receivedAt,
        })
      }
    } else {
      return NextResponse.json({
        success: true,
        found: true,
        value: plain.trim(),
        emailId: detail.id,
        subject: detail.subject,
        receivedAt: detail.receivedAt,
      })
    }
    return null
  }

  // Primary zero-lag path: scan shared 1.5s cache of newest 300 headers in RAM (bypasses Stalwart FTS index delay)
  let fallbackMailboxes = selected
  if (regMatch) {
    const regUpper = regMatch[1].toUpperCase()
    const regLower = regUpper.toLowerCase()
    const headerResults: RecentHeadersResult[] = await Promise.all(
      selected.map((mb) => getRecentMailboxHeadersDetailed(mb, 300))
    )
    const recentMatches = headerResults
      .flatMap((r) => r.items)
      .filter((em) => {
        if (afterMs && new Date(em.receivedAt).getTime() < afterMs) return false
        const toHit = em.to.some((p) => p.email.toLowerCase().includes(regLower))
        if (toHit) return true
        return (
          em.subject.toUpperCase().includes(regUpper) ||
          em.preview.toUpperCase().includes(regUpper)
        )
      })
      .sort((a, b) => new Date(b.receivedAt).getTime() - new Date(a.receivedAt).getTime())

    for (const item of recentMatches) {
      const res = await tryMatchCandidate(item)
      if (res) return res
    }

    // Only run expensive Stalwart FTS fallback on mailboxes whose recent-300 window did NOT already cover [afterMs..now].
    // Crucially prevents "waiting for OTP" misses and failing Stalwart states from hammering FTS across every worker!
    const metaById = new Map(headerResults.map((r) => [r.mailboxId, r]))
    fallbackMailboxes = selected.filter((mb) => {
      const meta = metaById.get(mb.id)
      if (!meta) return true
      if (meta.failed) return false
      if (meta.completeWindow) return false
      if (afterMs > 0 && meta.oldestReceivedAtMs !== null && meta.oldestReceivedAtMs <= afterMs) {
        return false
      }
      return true
    })
  }

  if (fallbackMailboxes.length === 0) {
    return NextResponse.json({ success: true, found: false })
  }

  // Fallback JMAP search (only for older emails outside the newest 300 headers or non-reg queries)
  const jmapQuery = regMatch && !params.regex ? regMatch[1] : params.query
  const results = await Promise.all(
    fallbackMailboxes.map((mb) =>
      queryEmails(mb, {
        q: jmapQuery,
        allNonTrash: true,
        limit: 6,
        includeCounts: false,
      }).catch(() => ({ emails: [] as Array<{ id: string; mailboxId: string; subject: string; preview: string; receivedAt: string }> }))
    )
  )

  const candidates = results
    .flatMap((r) => r.emails)
    .filter((e) => !afterMs || new Date(e.receivedAt).getTime() >= afterMs)
    .sort((a, b) => new Date(b.receivedAt).getTime() - new Date(a.receivedAt).getTime())

  for (const item of candidates) {
    const res = await tryMatchCandidate(item)
    if (res) return res
  }

  return NextResponse.json({ success: true, found: false })
}

export async function POST(req: Request) {
  let body: Record<string, unknown> = {}
  try {
    body = await req.json()
  } catch {
    body = {}
  }

  if (!(await authorizeRequest(req, body))) {
    return NextResponse.json({ success: false, message: 'Unauthorized' }, { status: 401 })
  }

  const query = String(body.query || '').trim()
  if (!query) {
    return NextResponse.json({ success: false, message: 'query is required' }, { status: 400 })
  }

  return handleLookup(req, {
    query,
    extract: (body.extract as 'otp' | 'link' | 'text') || 'otp',
    mailboxId: body.mailboxId ? String(body.mailboxId) : undefined,
    linkContains: body.linkContains ? String(body.linkContains) : undefined,
    regex: body.regex ? String(body.regex) : undefined,
    after: body.after ? String(body.after) : undefined,
  })
}

export async function GET(req: Request) {
  if (!(await authorizeRequest(req))) {
    return NextResponse.json({ success: false, message: 'Unauthorized' }, { status: 401 })
  }

  const { searchParams } = new URL(req.url)
  const query = (searchParams.get('query') || searchParams.get('q') || '').trim()
  if (!query) {
    return NextResponse.json({ success: false, message: 'query is required' }, { status: 400 })
  }

  return handleLookup(req, {
    query,
    extract: (searchParams.get('extract') as 'otp' | 'link' | 'text') || 'otp',
    mailboxId: searchParams.get('mailboxId') || undefined,
    linkContains: searchParams.get('linkContains') || undefined,
    regex: searchParams.get('regex') || undefined,
    after: searchParams.get('after') || undefined,
  })
}
