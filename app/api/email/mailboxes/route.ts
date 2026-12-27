import { NextResponse } from 'next/server'
import {
  createMailbox,
  deleteMailbox,
  listMailboxes,
  requireEmailSession,
} from '@/lib/mail/permissions'
import { isStalwartConfigured } from '@/lib/mail/stalwart'

export async function GET() {
  const authErr = await requireEmailSession()
  if (authErr) return authErr

  try {
    const mailboxes = await listMailboxes()
    // Never return raw passwords to the browser
    const safe = mailboxes.map(({ stalwartPassword: _, ...rest }) => rest)
    return NextResponse.json({
      success: true,
      configured: isStalwartConfigured(),
      mailboxes: safe,
    })
  } catch (e) {
    console.error('GET /api/email/mailboxes error:', e)
    return NextResponse.json(
      { success: false, message: 'Failed to list mailboxes' },
      { status: 500 }
    )
  }
}

export async function POST(req: Request) {
  const authErr = await requireEmailSession({ adminOnly: true })
  if (authErr) return authErr

  try {
    const body = await req.json()
    const address = String(body.address || '').trim().toLowerCase()
    const label = String(body.label || address).trim()
    const stalwartUsername = String(body.stalwartUsername || address).trim()
    const stalwartPassword = body.stalwartPassword ? String(body.stalwartPassword) : undefined

    if (!address || !address.includes('@')) {
      return NextResponse.json(
        { success: false, message: 'Valid email address is required' },
        { status: 400 }
      )
    }

    const created = await createMailbox({
      label,
      address,
      stalwartUsername,
      stalwartPassword,
    })
    const { stalwartPassword: _, ...safe } = created
    return NextResponse.json({ success: true, mailbox: safe })
  } catch (e) {
    console.error('POST /api/email/mailboxes error:', e)
    return NextResponse.json(
      { success: false, message: 'Failed to create mailbox' },
      { status: 500 }
    )
  }
}

export async function DELETE(req: Request) {
  const authErr = await requireEmailSession({ adminOnly: true })
  if (authErr) return authErr

  try {
    const { searchParams } = new URL(req.url)
    const id = searchParams.get('id') || ''
    const deleted = await deleteMailbox(id)
    return NextResponse.json({ success: deleted })
  } catch (e) {
    console.error('DELETE /api/email/mailboxes error:', e)
    return NextResponse.json(
      { success: false, message: 'Failed to delete mailbox' },
      { status: 500 }
    )
  }
}
