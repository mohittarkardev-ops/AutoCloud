import Link from 'next/link'
import { ArrowLeft } from 'lucide-react'
import { getAuthRole } from '@/app/actions/auth'
import { MailPortalNav } from '@/components/MailPortalNav'
import { Sidebar } from '@/components/Sidebar'
import { getMailboxById } from '@/lib/mail/permissions'
import { getEmailById, isStalwartConfigured } from '@/lib/mail/stalwart'

export const dynamic = 'force-dynamic'

export default async function EmailDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ emailId: string }>
  searchParams: Promise<{ mailboxId?: string }>
}) {
  const { emailId } = await params
  const { mailboxId = '' } = await searchParams

  const role = await getAuthRole()
  const isAdmin = role === 'admin'

  const wrap = (content: React.ReactNode) =>
    isAdmin ? (
      <div className="flex min-h-screen bg-background">
        <Sidebar />
        <main className="flex-1 p-6 lg:p-8 max-w-5xl mx-auto w-full min-w-0">
          {content}
        </main>
      </div>
    ) : (
      <div className="min-h-screen bg-background flex flex-col">
        <MailPortalNav />
        <main className="flex-1 p-6 lg:p-8 max-w-5xl mx-auto w-full min-w-0">
          {content}
        </main>
      </div>
    )

  if (!isStalwartConfigured()) {
    return wrap(
      <div className="space-y-4">
        <Link href="/email" className="inline-flex items-center gap-2 text-sm text-primary hover:underline">
          <ArrowLeft size={16} /> Back to Inbox
        </Link>
        <div className="rounded-3xl bg-card p-8 border border-border">
          <h1 className="text-xl font-semibold">Stalwart Not Connected</h1>
          <p className="text-sm text-muted-foreground mt-2">
            Set <code>STALWART_URL</code> in <code>.env.local</code> to load emails.
          </p>
        </div>
      </div>
    )
  }

  const mailbox = await getMailboxById(mailboxId)
  const email = mailbox ? await getEmailById(mailbox, decodeURIComponent(emailId)) : null

  if (!email) {
    return wrap(
      <div className="space-y-4">
        <Link href="/email" className="inline-flex items-center gap-2 text-sm text-primary hover:underline">
          <ArrowLeft size={16} /> Back to Inbox
        </Link>
        <div className="rounded-3xl bg-card p-8 border border-border">
          <h1 className="text-xl font-semibold">Email not found</h1>
        </div>
      </div>
    )
  }

  const sender = email.from[0]

  return wrap(
    <div className="space-y-4">
      <Link href="/email" className="inline-flex items-center gap-2 text-sm font-medium text-primary hover:underline">
        <ArrowLeft size={16} /> Back to Inbox
      </Link>
      <div className="rounded-3xl bg-card p-6 md:p-8 border border-border space-y-6">
        <div className="border-b border-border pb-4 space-y-2">
          <h1 className="text-2xl font-semibold text-foreground">{email.subject}</h1>
          <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-muted-foreground">
            <span>
              From: <strong className="text-foreground">{sender?.name || sender?.email}</strong>{' '}
              {sender?.name ? `<${sender.email}>` : ''}
            </span>
            <span>{email.receivedAt ? new Date(email.receivedAt).toLocaleString() : ''}</span>
          </div>
          <div className="text-xs text-muted-foreground">Mailbox: {email.mailboxAddress}</div>
        </div>
        <div
          className="prose prose-sm max-w-none text-foreground overflow-x-auto [&_table]:!max-w-full [&_img]:!max-w-full [&_img]:!h-auto"
          dangerouslySetInnerHTML={{ __html: email.sanitizedHtml }}
        />
      </div>
    </div>
  )
}
