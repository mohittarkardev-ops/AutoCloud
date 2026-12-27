import { Sidebar } from '@/components/Sidebar'
import EmailInboxClient from '@/components/EmailInboxClient'

export const dynamic = 'force-dynamic'

export default function EmailPage() {
  return (
    <div className="flex min-h-screen bg-background">
      <Sidebar />
      <main className="flex-1 p-6 lg:p-8 max-w-[1600px] mx-auto w-full min-w-0">
        <EmailInboxClient />
      </main>
    </div>
  )
}
