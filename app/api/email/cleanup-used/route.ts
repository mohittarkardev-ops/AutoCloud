import { NextResponse } from 'next/server'
import { purgeUsedOtpEmails } from '@/lib/mail/liveFeed'
import { requireEmailSession } from '@/lib/mail/permissions'

function isLocalOrApiKey(req: Request): boolean {
  const host = (req.headers.get('host') || '').toLowerCase()
  const fwd = (req.headers.get('x-forwarded-for') || '').trim()
  if (!fwd && (host.startsWith('127.0.0.1') || host.startsWith('localhost'))) {
    return true
  }
  const key = (process.env.AUTOCLOUD_MAIL_API_KEY || '').trim()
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
  const result = await purgeUsedOtpEmails(mins)
  return NextResponse.json({ success: true, minutes: mins, ...result })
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
