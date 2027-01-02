import { NextResponse } from 'next/server'
import {
  getRetentionPolicy,
  listMailboxes,
  requireEmailSession,
  saveRetentionPolicy,
} from '@/lib/mail/permissions'
import { isStalwartConfigured, purgeOlderThanMinutes } from '@/lib/mail/stalwart'

export async function GET() {
  const authErr = await requireEmailSession()
  if (authErr) return authErr

  try {
    const policy = await getRetentionPolicy()
    return NextResponse.json({ success: true, policy })
  } catch (e) {
    console.error('GET /api/email/retention error:', e)
    return NextResponse.json({ success: false, message: 'Failed to load policy' }, { status: 500 })
  }
}

export async function POST(req: Request) {
  const authErr = await requireEmailSession({ adminOnly: true })
  if (authErr) return authErr

  try {
    const body = await req.json()
    if (body.action === 'run_now') {
      const policy = await saveRetentionPolicy({
        ...(body.enabled !== undefined ? { enabled: Boolean(body.enabled) } : {}),
        ...(body.inboxRetentionDays !== undefined ? { inboxRetentionDays: Number(body.inboxRetentionDays) } : {}),
        ...(body.trashRetentionDays !== undefined ? { trashRetentionDays: Number(body.trashRetentionDays) } : {}),
      })
      if (!isStalwartConfigured()) {
        return NextResponse.json({
          success: false,
          message: 'Stalwart is not configured yet',
        }, { status: 400 })
      }
      const mailboxes = (await listMailboxes()).filter((m) => m.active)
      let deletedCount = 0
      let hasMore = false
      for (const mb of mailboxes) {
        for (const [role, days] of [
          ['inbox', policy.inboxRetentionDays],
          ['trash', policy.trashRetentionDays],
        ] as const) {
          try {
            const res = await purgeOlderThanMinutes(mb, Math.max(0, days) * 24 * 60, role, 10)
            deletedCount += res.deleted
            if (res.hasMore) hasMore = true
          } catch (err) {
            console.error(`Retention purge failed for ${mb.address} (${role}):`, err)
          }
        }
      }
      const updated = await saveRetentionPolicy({
        lastRunAt: new Date().toISOString(),
        lastDeletedCount: deletedCount,
      })
      return NextResponse.json({ success: true, deletedCount, hasMore, policy: updated })
    }

    const updated = await saveRetentionPolicy({
      enabled: Boolean(body.enabled),
      inboxRetentionDays: Number(body.inboxRetentionDays ?? 30),
      trashRetentionDays: Number(body.trashRetentionDays ?? 7),
    })
    return NextResponse.json({ success: true, policy: updated })
  } catch (e) {
    console.error('POST /api/email/retention error:', e)
    return NextResponse.json(
      { success: false, message: e instanceof Error ? e.message : 'Retention action failed' },
      { status: 500 }
    )
  }
}
