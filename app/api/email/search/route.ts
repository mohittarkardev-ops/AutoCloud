import { NextResponse } from 'next/server'
import { listMailboxes, requireEmailSession } from '@/lib/mail/permissions'
import { isStalwartConfigured, queryEmails } from '@/lib/mail/stalwart'
import type { MailFolderRole } from '@/lib/mail/types'

export async function GET(req: Request) {
  const authErr = await requireEmailSession()
  if (authErr) return authErr

  try {
    const { searchParams } = new URL(req.url)
    const q = searchParams.get('q') || undefined
    const from = searchParams.get('from') || undefined
    const subject = searchParams.get('subject') || undefined
    const dateFrom = searchParams.get('dateFrom') || undefined
    const dateTo = searchParams.get('dateTo') || undefined
    const folder = (searchParams.get('folder') || 'inbox') as MailFolderRole
    const mailboxId = searchParams.get('mailboxId') || ''
    const limit = Number(searchParams.get('limit') || 40)

    if (!isStalwartConfigured()) {
      return NextResponse.json({ success: true, configured: false, emails: [], total: 0 })
    }

    const mailboxes = (await listMailboxes()).filter((m) => m.active)
    const selected = mailboxId && mailboxId !== 'all'
      ? mailboxes.filter((m) => m.id === mailboxId)
      : mailboxes

    const results = await Promise.all(
      selected.map((mb) =>
        queryEmails(mb, { q, from, subject, dateFrom, dateTo, folder, limit, includeCounts: false })
      )
    )

    const emails = results
      .flatMap((r) => r.emails)
      .sort((a, b) => new Date(b.receivedAt).getTime() - new Date(a.receivedAt).getTime())
      .slice(0, limit)

    return NextResponse.json({
      success: true,
      configured: true,
      emails,
      total: results.reduce((acc, r) => acc + r.total, 0),
    })
  } catch (e) {
    console.error('GET /api/email/search error:', e)
    return NextResponse.json(
      { success: false, message: e instanceof Error ? e.message : 'Search failed' },
      { status: 500 }
    )
  }
}
