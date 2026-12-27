import { getAuthRole } from '@/app/actions/auth'
import { MailPortalNav } from '@/components/MailPortalNav'
import { Sidebar } from '@/components/Sidebar'
import EmailInboxClient from '@/components/EmailInboxClient'

export const dynamic = 'force-dynamic'

export default async function EmailPage() {
  const role = await getAuthRole()
  const isAdmin = role === 'admin'

  if (!isAdmin) {
    return (
      <div className="min-h-screen bg-background flex flex-col">
        <MailPortalNav />
        <main className="flex-1 p-6 lg:p-8 max-w-[1600px] mx-auto w-full min-w-0">
          <EmailInboxClient isAdmin={false} />
        </main>
      </div>
    )
  }

  return (
    <div className="flex min-h-screen bg-background">
      <Sidebar />
      <main className="flex-1 p-6 lg:p-8 max-w-[1600px] mx-auto w-full min-w-0">
        <EmailInboxClient isAdmin />
      </main>
    </div>
  )
}
