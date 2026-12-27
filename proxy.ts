// web-dashboard/proxy.ts
import { NextResponse } from 'next/server'
import type { NextRequest } from 'next/server'

const EMPLOYEE_ALLOWED_PREFIXES = ['/live-feed', '/email']

export function proxy(request: NextRequest) {
  const adminSession = request.cookies.get('admin_session')?.value === 'authenticated'
  const mailSession = request.cookies.get('mail_session')?.value === 'authenticated'
  const pathname = request.nextUrl.pathname
  const isLoginPage = pathname === '/login'

  // Python Wrapper API ko bypass karne do (unhe UI login nahi chahiye)
  if (pathname.startsWith('/api')) return NextResponse.next()

  // Not logged in at all -> /login
  if (!adminSession && !mailSession && !isLoginPage) {
    return NextResponse.redirect(new URL('/login', request.url))
  }

  // Already logged in and visiting /login -> redirect to role home
  if ((adminSession || mailSession) && isLoginPage) {
    return NextResponse.redirect(
      new URL(adminSession ? '/' : '/live-feed', request.url)
    )
  }

  // Employee-only session: restrict strictly to /live-feed and /email*
  if (!adminSession && mailSession) {
    const allowed = EMPLOYEE_ALLOWED_PREFIXES.some(
      (p) => pathname === p || pathname.startsWith(`${p}/`)
    )
    if (!allowed) {
      return NextResponse.redirect(new URL('/live-feed', request.url))
    }
  }

  return NextResponse.next()
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'],
}
