// web-dashboard/app/actions/auth.ts
'use server'

import { cookies } from 'next/headers'
import clientPromise from '@/lib/mongodb'
import bcrypt from 'bcryptjs'

export type AuthRole = 'admin' | 'employee' | null

export async function getAuthRole(): Promise<AuthRole> {
  const cookieStore = await cookies()
  if (cookieStore.get('admin_session')?.value === 'authenticated') return 'admin'
  if (cookieStore.get('mail_session')?.value === 'authenticated') return 'employee'
  return null
}

async function verifyEmployeePassword(password: string): Promise<boolean> {
  const envPass = (process.env.EMPLOYEE_PASSWORD || 'Mail@123').trim()
  if (envPass && password === envPass) return true

  try {
    const client = await clientPromise
    const db = client.db('automation_db')
    const emp = await db.collection('admins').findOne({ role: 'employee' })
    if (emp?.password) {
      return await bcrypt.compare(password, String(emp.password))
    }
  } catch {
    // ignore DB lookup fallback error
  }
  return false
}

export async function login(password: string, mode: 'admin' | 'employee' = 'admin') {
  if (!password) {
    return { success: false, error: 'Password is required' }
  }

  try {
    const cookieStore = await cookies()

    if (mode === 'employee') {
      const ok = await verifyEmployeePassword(password)
      if (!ok) {
        return { success: false, error: 'Incorrect employee password' }
      }
      cookieStore.delete('admin_session')
      cookieStore.set('mail_session', 'authenticated', {
        httpOnly: true,
        sameSite: 'lax',
        secure: false,
        maxAge: 60 * 60 * 12,
        path: '/',
      })
      return { success: true, role: 'employee' as const, redirectTo: '/live-feed' }
    }

    const client = await clientPromise
    const db = client.db('automation_db')
    const admin = await db.collection('admins').findOne({ role: 'superadmin' })

    if (!admin) {
      return { success: false, error: 'Admin account not configured in database' }
    }

    const isMatch = await bcrypt.compare(password, admin.password)
    if (isMatch) {
      cookieStore.delete('mail_session')
      cookieStore.set('admin_session', 'authenticated', {
        httpOnly: true,
        sameSite: 'lax',
        secure: false,
        maxAge: 60 * 60 * 12,
        path: '/',
      })
      return { success: true, role: 'admin' as const, redirectTo: '/' }
    }

    return { success: false, error: 'Incorrect password' }
  } catch (error) {
    console.error('Login Error:', error)
    return { success: false, error: 'Server error during authentication' }
  }
}

export async function logout() {
  const cookieStore = await cookies()
  cookieStore.delete('admin_session')
  cookieStore.delete('mail_session')
}
