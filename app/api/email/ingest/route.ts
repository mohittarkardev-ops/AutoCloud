import { NextResponse } from 'next/server'
import { ingestWebhookEmail, syncLiveFeedFromStalwart } from '@/lib/mail/liveFeed'
import { requireEmailSession } from '@/lib/mail/permissions'

/**
 * Webhook / Push endpoint for Stalwart (or external mail relay).
 * Accepts either:
 *   - { subject, text, html, receivedAt } for <50ms direct ingest, OR
 *   - { triggerSync: true } to immediately pull the newest email from Stalwart.
 * Secured by MAIL_API_KEY (x-api-key / Bearer) or admin_session.
 */
export async function POST(req: Request) {
  const authErr = await requireEmailSession()
  if (authErr) return authErr

  try {
    const body = await req.json().catch(() => ({}))
    if (body.subject || body.text || body.html) {
      const result = await ingestWebhookEmail({
        subject: body.subject,
        text: body.text,
        html: body.html,
        receivedAt: body.receivedAt,
      })
      return NextResponse.json({ success: true, ...result })
    }

    await syncLiveFeedFromStalwart(true)
    return NextResponse.json({ success: true, synced: true })
  } catch (e) {
    console.error('POST /api/email/ingest error:', e)
    return NextResponse.json(
      { success: false, message: e instanceof Error ? e.message : 'Ingest failed' },
      { status: 500 }
    )
  }
}
