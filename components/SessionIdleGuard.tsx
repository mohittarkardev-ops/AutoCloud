'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { usePathname, useRouter } from 'next/navigation'
import { Clock, LogOut } from 'lucide-react'

const IDLE_TIMEOUT_MS = 15 * 60 * 1000 // 15 minutes
const WARN_BEFORE_MS = 60 * 1000 // Show countdown in last 60 seconds
const LAST_ACTIVITY_KEY = 'autocloud_last_activity'
const FORCE_LOGOUT_KEY = 'autocloud_force_logout'

export function broadcastLogout() {
  try {
    localStorage.setItem(FORCE_LOGOUT_KEY, String(Date.now()))
  } catch {
    // ignore storage errors
  }
}

export function SessionIdleGuard() {
  const pathname = usePathname()
  const router = useRouter()
  const [secondsLeft, setSecondsLeft] = useState<number | null>(null)
  const loggingOutRef = useRef(false)
  const lastActivityRef = useRef<number>(Date.now())

  const isLoginPage = pathname === '/login'

  const performLogout = useCallback(
    async (reason: 'idle' | 'manual') => {
      if (loggingOutRef.current) return
      loggingOutRef.current = true
      setSecondsLeft(null)
      try {
        await fetch('/api/auth/logout', { method: 'POST', cache: 'no-store' })
      } catch {
        // ignore network errors during logout
      }
      if (reason === 'idle') {
        try {
          localStorage.setItem(FORCE_LOGOUT_KEY, String(Date.now()))
        } catch {
          // ignore
        }
      }
      router.replace(reason === 'idle' ? '/login?reason=idle' : '/login')
      router.refresh()
    },
    [router]
  )

  const recordActivity = useCallback(() => {
    if (loggingOutRef.current) return
    const now = Date.now()
    // Throttle localStorage writes to once per second
    if (now - lastActivityRef.current < 1000) return
    lastActivityRef.current = now
    setSecondsLeft(null)
    try {
      localStorage.setItem(LAST_ACTIVITY_KEY, String(now))
    } catch {
      // ignore
    }
  }, [])

  useEffect(() => {
    if (isLoginPage) {
      loggingOutRef.current = false
      setSecondsLeft(null)
      return
    }

    const now = Date.now()
    lastActivityRef.current = now
    try {
      localStorage.setItem(LAST_ACTIVITY_KEY, String(now))
    } catch {
      // ignore
    }

    const events = ['mousemove', 'mousedown', 'keydown', 'scroll', 'touchstart', 'click'] as const
    events.forEach((ev) => window.addEventListener(ev, recordActivity, { passive: true }))

    const onStorage = (e: StorageEvent) => {
      if (e.key === LAST_ACTIVITY_KEY && e.newValue) {
        const ts = Number(e.newValue)
        if (!Number.isNaN(ts) && ts > lastActivityRef.current) {
          lastActivityRef.current = ts
          setSecondsLeft(null)
        }
      } else if (e.key === FORCE_LOGOUT_KEY) {
        performLogout('manual')
      }
    }
    window.addEventListener('storage', onStorage)

    const timer = setInterval(() => {
      let last = lastActivityRef.current
      try {
        const stored = Number(localStorage.getItem(LAST_ACTIVITY_KEY) || 0)
        if (stored > last) last = stored
      } catch {
        // ignore
      }
      const elapsed = Date.now() - last
      const remaining = IDLE_TIMEOUT_MS - elapsed
      if (remaining <= 0) {
        performLogout('idle')
      } else if (remaining <= WARN_BEFORE_MS) {
        setSecondsLeft(Math.ceil(remaining / 1000))
      } else {
        setSecondsLeft(null)
      }
    }, 1000)

    return () => {
      events.forEach((ev) => window.removeEventListener(ev, recordActivity))
      window.removeEventListener('storage', onStorage)
      clearInterval(timer)
    }
  }, [isLoginPage, performLogout, recordActivity])

  if (isLoginPage || secondsLeft === null) return null

  return (
    <div className="fixed bottom-4 right-4 z-50 max-w-sm rounded-2xl border border-border bg-card p-4 shadow-xl">
      <div className="flex items-start gap-3">
        <div className="rounded-xl bg-[#FDF4E3] p-2 text-[#D98A1C]">
          <Clock size={18} />
        </div>
        <div className="flex-1 min-w-0">
          <p className="text-sm font-semibold text-foreground">Session expiring soon</p>
          <p className="text-xs text-muted-foreground mt-0.5">
            Logging out in <span className="font-mono font-bold text-[#D98A1C]">{secondsLeft}s</span> due to inactivity.
          </p>
          <div className="flex items-center gap-2 mt-3">
            <button
              type="button"
              onClick={recordActivity}
              className="px-3 py-1.5 rounded-full bg-primary text-primary-foreground text-xs font-medium hover:opacity-90 transition"
            >
              Stay Logged In
            </button>
            <button
              type="button"
              onClick={() => performLogout('manual')}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full bg-muted text-foreground text-xs font-medium hover:bg-accent transition"
            >
              <LogOut size={12} />
              Logout
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
