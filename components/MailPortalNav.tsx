'use client'

import Link from 'next/link'
import { usePathname, useRouter } from 'next/navigation'
import { LogOut, Mail, ShieldCheck, Zap } from 'lucide-react'
import { logout } from '@/app/actions/auth'
import { broadcastLogout } from '@/components/SessionIdleGuard'

export function MailPortalNav() {
  const pathname = usePathname()
  const router = useRouter()

  const handleLogout = async () => {
    await logout()
    broadcastLogout()
    router.push('/login')
    router.refresh()
  }

  const nav = [
    { name: 'Live OTP Feed', href: '/live-feed', icon: Zap },
    { name: 'Email Inbox', href: '/email', icon: Mail },
  ]

  return (
    <header className="sticky top-0 z-30 border-b border-border bg-card/95 backdrop-blur">
      <div className="max-w-[1600px] mx-auto px-6 lg:px-8 h-16 flex items-center justify-between gap-4">
        <div className="flex items-center gap-6">
          <div className="flex items-center gap-2.5">
            <div className="h-9 w-9 rounded-xl bg-primary text-primary-foreground flex items-center justify-center shadow-sm">
              <ShieldCheck size={18} />
            </div>
            <div>
              <span className="text-sm font-bold tracking-tight text-foreground">
                AutoCloud Mail
              </span>
              <span className="block text-[10px] text-muted-foreground leading-none">
                Employee OTP & Inbox Portal
              </span>
            </div>
          </div>

          <nav className="flex items-center gap-1.5">
            {nav.map((item) => {
              const Icon = item.icon
              const active = pathname === item.href || pathname.startsWith(`${item.href}/`)
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  className={`inline-flex items-center gap-2 h-9 px-4 rounded-full text-xs font-medium transition ${
                    active
                      ? 'bg-primary text-primary-foreground shadow-sm'
                      : 'text-muted-foreground hover:bg-accent hover:text-foreground'
                  }`}
                >
                  <Icon size={14} />
                  {item.name}
                </Link>
              )
            })}
          </nav>
        </div>

        <button
          type="button"
          onClick={handleLogout}
          className="inline-flex items-center gap-1.5 h-9 px-4 rounded-full border border-border bg-background text-xs font-medium text-muted-foreground hover:text-foreground hover:bg-accent transition"
        >
          <LogOut size={14} />
          Logout
        </button>
      </div>
    </header>
  )
}
