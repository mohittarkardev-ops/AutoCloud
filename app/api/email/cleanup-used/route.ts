import { NextResponse } from 'next/server'
import { purgeUsedOtpEmails } from '@/lib/mail/liveFeed'
import { listMailboxes, requireEmailSession } from '@/lib/mail/permissions'
import { isStalwartConfigured, purgeOlderThanMinutes } from '@/lib/mail/stalwart'

function isLocalLoopback(ip: string): boolean {
  const clean = ip.split(',')[0]?.trim().toLowerCase() || ''
  return !clean || clean === '127.0.0.1' || clean === '::1' || clean === '::ffff:127.0.0.1'
}

function isLocalHostHeader(value: string): boolean {
  const h = value.split(',')[0]?.trim().toLowerCase() || ''
  return (
    h === '127.0.0.1' ||
    h.startsWith('127.0.0.1:') ||
    h === 'localhost' ||
    h.startsWith('localhost:')
  )
}

function isLocalOrApiKey(req: Request): boolean {
  const host = (req.headers.get('host') || '').trim()
  const fwd = (req.headers.get('x-forwarded-for') || '').trim()
  const fwdHost = (req.headers.get('x-forwarded-host') || '').trim()
  if (
    isLocalHostHeader(host) &&
    (!fwdHost || isLocalHostHeader(fwdHost)) &&
    isLocalLoopback(fwd)
  ) {
    return true
  }
  const key = (process.env.MAIL_API_KEY || process.env.AUTOCLOUD_MAIL_API_KEY || '').trim()
  const provided = (req.headers.get('x-api-key') || '').trim()
  return Boolean(key && provided && key === provided)
}

async function handleCleanup(req: Request) {
  if (!isLocalOrApiKey(req)) {
    const authErr = await requireEmailSession()
    if (authErr) return authErr
  }
  const url = new URL(req.url)
  const mins = Math.max(1, Number(url.searchParams.get('minutes') || 5) || 5)
  const maxAgeHours = url.searchParams.has('maxAgeHours')
    ? Math.max(0, Number(url.searchParams.get('maxAgeHours')) || 0)
    : 6
  const batches = Math.min(20, Math.max(1, Number(url.searchParams.get('batches') || 10) || 10))
  const purgeAll = url.searchParams.get('purgeAll') === '1'

  const result = await purgeUsedOtpEmails(mins)

  let oldDeleted = 0
  let hasMore = false
  const errors: string[] = []
  if ((maxAgeHours > 0 || purgeAll) && isStalwartConfigured()) {
    const mailboxes = (await listMailboxes()).filter((m) => m.active)
    const olderMinutes = purgeAll ? 0 : Math.round(maxAgeHours * 60)
    for (const mb of mailboxes) {
      for (const role of ['inbox', 'trash', 'junk'] as const) {
        try {
          const res = await purgeOlderThanMinutes(mb, olderMinutes, role, batches)
          oldDeleted += res.deleted
          if (res.hasMore) hasMore = true
        } catch (err) {
          errors.push(`${mb.address}/${role}: ${err instanceof Error ? err.message : 'failed'}`)
        }
      }
    }
  }

  return NextResponse.json({
    success: true,
    minutes: mins,
    ...result,
    maxAgeHours,
    oldDeleted,
    hasMore,
    ...(errors.length ? { errors } : {}),
  })
}

export async function GET(req: Request) {
  try {
    return await handleCleanup(req)
  } catch (e: unknown) {
    return NextResponse.json(
      { success: false, message: e instanceof Error ? e.message : 'Cleanup failed' },
      { status: 500 }
    )
  }
}

export async function POST(req: Request) {
  return GET(req)
}
