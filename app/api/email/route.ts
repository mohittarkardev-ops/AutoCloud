import { NextResponse } from 'next/server'
import { getMailboxById, listMailboxes, requireEmailSession } from '@/lib/mail/permissions'
import { emptyFolder, isStalwartConfigured, queryEmails, updateEmails } from '@/lib/mail/stalwart'
import type { BulkEmailAction, FolderCounts, MailFolderRole } from '@/lib/mail/types'

const EMPTY_COUNTS: FolderCounts = {
  inbox: { total: 0, unread: 0 },
  starred: { total: 0, unread: 0 },
  archive: { total: 0, unread: 0 },
  junk: { total: 0, unread: 0 },
  trash: { total: 0, unread: 0 },
}

export async function GET(req: Request) {
  const authErr = await requireEmailSession()
  if (authErr) return authErr

  try {
    const { searchParams } = new URL(req.url)
    const folder = (searchParams.get('folder') || 'inbox') as MailFolderRole
    const mailboxId = searchParams.get('mailboxId') || ''
    const limit = Math.min(100, Math.max(10, Number(searchParams.get('limit') || 50)))
    const page = Math.max(1, Number(searchParams.get('page') || 1))
    const offset = searchParams.has('offset')
      ? Math.max(0, Number(searchParams.get('offset') || 0))
      : (page - 1) * limit

    const mailboxes = await listMailboxes()
    if (!isStalwartConfigured()) {
      return NextResponse.json({
        success: true,
        configured: false,
        mailboxes,
        emails: [],
        total: 0,
        counts: EMPTY_COUNTS,
      })
    }

    const activeBoxes = mailboxes.filter((m) => m.active)
    const selected = mailboxId && mailboxId !== 'all'
      ? activeBoxes.filter((m) => m.id === mailboxId)
      : activeBoxes

    if (selected.length === 0) {
      return NextResponse.json({
        success: true,
        configured: true,
        mailboxes,
        emails: [],
        total: 0,
        counts: EMPTY_COUNTS,
      })
    }

    const results = await Promise.all(
      selected.map((mb) => queryEmails(mb, { folder, limit, offset }))
    )

    const emails = results
      .flatMap((r) => r.emails)
      .sort((a, b) => new Date(b.receivedAt).getTime() - new Date(a.receivedAt).getTime())
      .slice(0, limit)

    const total = results.reduce((acc, r) => acc + r.total, 0)
    const counts = results.reduce<FolderCounts>(
      (acc, r) => ({
        inbox: { total: acc.inbox.total + r.counts.inbox.total, unread: acc.inbox.unread + r.counts.inbox.unread },
        starred: { total: acc.starred.total + r.counts.starred.total, unread: acc.starred.unread + r.counts.starred.unread },
        archive: { total: acc.archive.total + r.counts.archive.total, unread: acc.archive.unread + r.counts.archive.unread },
        junk: { total: acc.junk.total + r.counts.junk.total, unread: acc.junk.unread + r.counts.junk.unread },
        trash: { total: acc.trash.total + r.counts.trash.total, unread: acc.trash.unread + r.counts.trash.unread },
      }),
      EMPTY_COUNTS
    )

    return NextResponse.json({
      success: true,
      configured: true,
      mailboxes,
      emails,
      total,
      counts,
    })
  } catch (e) {
    console.error('GET /api/email error:', e)
    return NextResponse.json(
      { success: false, message: e instanceof Error ? e.message : 'Failed to fetch emails' },
      { status: 500 }
    )
  }
}

export async function POST(req: Request) {
  const authErr = await requireEmailSession()
  if (authErr) return authErr

  try {
    const body = await req.json()
    const action = body.action as BulkEmailAction | 'emptyFolder'

    if (action === 'emptyFolder') {
      const folder = (body.folder || 'trash') as MailFolderRole
      const mailboxId = String(body.mailboxId || 'all')
      const permanent = Boolean(body.permanent ?? folder === 'trash')
      const mailboxes = (await listMailboxes()).filter((m) => m.active)
      const selected =
        mailboxId && mailboxId !== 'all'
          ? mailboxes.filter((m) => m.id === mailboxId)
          : mailboxes
      let affected = 0
      let hasMore = false
      for (const mb of selected) {
        try {
          const res = await emptyFolder(mb, folder, permanent, 10)
          affected += res.affected
          if (res.hasMore) hasMore = true
        } catch (err) {
          console.error(`emptyFolder failed for mailbox ${mb.address}:`, err)
        }
      }
      return NextResponse.json({ success: true, affected, hasMore })
    }

    const items = Array.isArray(body.items)
      ? (body.items as Array<{ id: string; mailboxId: string }>)
      : []

    if (!action || items.length === 0) {
      return NextResponse.json(
        { success: false, message: 'action and items are required' },
        { status: 400 }
      )
    }

    // Group email IDs by mailboxId so each mailbox uses its own credentials
    const byMailbox = new Map<string, string[]>()
    for (const item of items) {
      if (!item?.id || !item?.mailboxId) continue
      const list = byMailbox.get(item.mailboxId) || []
      list.push(item.id)
      byMailbox.set(item.mailboxId, list)
    }

    for (const [mbId, ids] of byMailbox.entries()) {
      const mailbox = await getMailboxById(mbId)
      if (mailbox) {
        await updateEmails(mailbox, ids, action)
      }
    }

    return NextResponse.json({ success: true })
  } catch (e) {
    console.error('POST /api/email error:', e)
    return NextResponse.json(
      { success: false, message: e instanceof Error ? e.message : 'Bulk action failed' },
      { status: 500 }
    )
  }
}
