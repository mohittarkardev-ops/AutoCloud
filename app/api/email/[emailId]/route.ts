import { NextResponse } from 'next/server'
import { getMailboxById, requireEmailSession } from '@/lib/mail/permissions'
import { getEmailById, isStalwartConfigured, updateEmails } from '@/lib/mail/stalwart'
import type { BulkEmailAction } from '@/lib/mail/types'

export async function GET(
  req: Request,
  { params }: { params: Promise<{ emailId: string }> }
) {
  const authErr = await requireEmailSession()
  if (authErr) return authErr

  try {
    const { emailId } = await params
    const { searchParams } = new URL(req.url)
    const mailboxId = searchParams.get('mailboxId') || ''
    const markRead = searchParams.get('markRead') !== 'false'

    if (!isStalwartConfigured()) {
      return NextResponse.json({ success: false, message: 'Stalwart is not configured' }, { status: 400 })
    }

    const mailbox = await getMailboxById(mailboxId)
    if (!mailbox) {
      return NextResponse.json({ success: false, message: 'Mailbox not found' }, { status: 404 })
    }

    const email = await getEmailById(mailbox, decodeURIComponent(emailId))
    if (!email) {
      return NextResponse.json({ success: false, message: 'Email not found' }, { status: 404 })
    }

    if (markRead && !email.isRead) {
      // Non-blocking markRead so the email opens immediately
      updateEmails(mailbox, [email.id], 'markRead').catch((err) =>
        console.error('Background markRead failed:', err)
      )
      email.isRead = true
    }

    return NextResponse.json({ success: true, email })
  } catch (e) {
    console.error('GET /api/email/[emailId] error:', e)
    return NextResponse.json(
      { success: false, message: e instanceof Error ? e.message : 'Failed to load email' },
      { status: 500 }
    )
  }
}

export async function PATCH(
  req: Request,
  { params }: { params: Promise<{ emailId: string }> }
) {
  const authErr = await requireEmailSession()
  if (authErr) return authErr

  try {
    const { emailId } = await params
    const body = await req.json()
    const mailbox = await getMailboxById(body.mailboxId)
    if (!mailbox) {
      return NextResponse.json({ success: false, message: 'Mailbox not found' }, { status: 404 })
    }
    const action = body.action as BulkEmailAction
    await updateEmails(mailbox, [decodeURIComponent(emailId)], action)
    return NextResponse.json({ success: true })
  } catch (e) {
    console.error('PATCH /api/email/[emailId] error:', e)
    return NextResponse.json(
      { success: false, message: e instanceof Error ? e.message : 'Update failed' },
      { status: 500 }
    )
  }
}

export async function DELETE(
  req: Request,
  { params }: { params: Promise<{ emailId: string }> }
) {
  const authErr = await requireEmailSession()
  if (authErr) return authErr

  try {
    const { emailId } = await params
    const { searchParams } = new URL(req.url)
    const mailboxId = searchParams.get('mailboxId') || ''
    const permanent = searchParams.get('permanent') === 'true'

    const mailbox = await getMailboxById(mailboxId)
    if (!mailbox) {
      return NextResponse.json({ success: false, message: 'Mailbox not found' }, { status: 404 })
    }

    await updateEmails(
      mailbox,
      [decodeURIComponent(emailId)],
      permanent ? 'destroy' : 'trash'
    )
    return NextResponse.json({ success: true })
  } catch (e) {
    console.error('DELETE /api/email/[emailId] error:', e)
    return NextResponse.json(
      { success: false, message: e instanceof Error ? e.message : 'Delete failed' },
      { status: 500 }
    )
  }
}
