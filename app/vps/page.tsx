import { Sidebar } from '@/components/Sidebar'
import { VpsMonitorClient } from '@/components/VpsMonitorClient'

export const dynamic = 'force-dynamic'

export default function VpsPage() {
  return (
    <div className="flex min-h-screen bg-background">
      <Sidebar />
      <main className="flex-1 p-6 lg:p-8 max-w-[1600px] mx-auto w-full min-w-0">
        <VpsMonitorClient />
      </main>
    </div>
  )
}
