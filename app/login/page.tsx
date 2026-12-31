// web-dashboard/app/login/page.tsx
'use client'

import { useEffect, useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Lock, Mail, ShieldAlert } from 'lucide-react'
import { login } from '@/app/actions/auth'

export default function LoginPage() {
  const [mode, setMode] = useState<'admin' | 'employee'>('admin')
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const [idleNotice, setIdleNotice] = useState(false)
  const [isPending, startTransition] = useTransition()
  const router = useRouter()

  useEffect(() => {
    if (typeof window !== 'undefined') {
      const sp = new URLSearchParams(window.location.search)
      setIdleNotice(sp.get('reason') === 'idle')
    }
  }, [])

  const handleLogin = (e: React.FormEvent) => {
    e.preventDefault()
    setError('')

    startTransition(async () => {
      const result = await login(password, mode)
      if (result.success) {
        router.push(result.redirectTo || (mode === 'employee' ? '/live-feed' : '/'))
        router.refresh()
      } else {
        setError(result.error || 'Login failed')
      }
    })
  }

  return (
    <div className="min-h-screen flex items-center justify-center bg-muted/30 p-4">
      <Card className="w-full max-w-md shadow-lg border-primary/10">
        <CardHeader className="space-y-3 text-center pb-4">
          <div className="mx-auto bg-primary/10 w-12 h-12 rounded-full flex items-center justify-center">
            {mode === 'employee' ? (
              <Mail className="w-6 h-6 text-primary" />
            ) : (
              <Lock className="w-6 h-6 text-primary" />
            )}
          </div>
          <CardTitle className="text-2xl font-bold tracking-tight">
            {mode === 'employee' ? 'Mail & OTP Portal' : 'AutoCloud Admin'}
          </CardTitle>
          <CardDescription>
            {mode === 'employee'
              ? 'Enter the employee password to view Live OTP Feed and Email Inbox.'
              : 'Enter your master password to access the full control panel.'}
          </CardDescription>

          {/* Role switcher */}
          <div className="grid grid-cols-2 gap-1.5 p-1 rounded-full bg-muted border border-border mt-2">
            <button
              type="button"
              onClick={() => {
                setMode('admin')
                setError('')
              }}
              className={`h-8 rounded-full text-xs font-semibold transition ${
                mode === 'admin'
                  ? 'bg-card text-foreground shadow-sm'
                  : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              Admin
            </button>
            <button
              type="button"
              onClick={() => {
                setMode('employee')
                setError('')
              }}
              className={`h-8 rounded-full text-xs font-semibold transition ${
                mode === 'employee'
                  ? 'bg-card text-foreground shadow-sm'
                  : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              Employee (Mail &amp; OTP)
            </button>
          </div>
        </CardHeader>

        <CardContent>
          <form onSubmit={handleLogin} className="space-y-4">
            <div className="space-y-2">
              <Input
                type="password"
                placeholder="••••••••"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="text-center text-lg"
                disabled={isPending}
                required
              />
            </div>

            {idleNotice && !error && (
              <div className="flex items-center gap-2 text-sm text-amber-700 bg-amber-50 p-3 rounded-md">
                <Lock className="w-4 h-4 shrink-0" /> You were logged out automatically due to inactivity.
              </div>
            )}

            {error && (
              <div className="flex items-center gap-2 text-sm text-red-500 bg-red-50 p-3 rounded-md">
                <ShieldAlert className="w-4 h-4 shrink-0" /> {error}
              </div>
            )}

            <Button type="submit" className="w-full" disabled={isPending}>
              {isPending
                ? 'Authenticating...'
                : mode === 'employee'
                ? 'Open Mail & OTP Portal'
                : 'Access Dashboard'}
            </Button>
          </form>
        </CardContent>
      </Card>
    </div>
  )
}
