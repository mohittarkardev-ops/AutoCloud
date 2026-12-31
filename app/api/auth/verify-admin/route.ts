import { NextResponse } from 'next/server'
import bcrypt from 'bcryptjs'
import clientPromise from '@/lib/mongodb'

export async function POST(req: Request) {
  try {
    const body = await req.json().catch(() => ({}))
    const password = typeof body?.password === 'string' ? body.password : ''
    if (!password) {
      return NextResponse.json(
        { success: false, error: 'Password is required' },
        { status: 400 }
      )
    }

    const client = await clientPromise
    const db = client.db('automation_db')
    const admin = await db.collection('admins').findOne({ role: 'superadmin' })

    if (!admin?.password) {
      return NextResponse.json(
        { success: false, error: 'Admin account not configured in database' },
        { status: 500 }
      )
    }

    const isMatch = await bcrypt.compare(password, String(admin.password))
    if (!isMatch) {
      return NextResponse.json(
        { success: false, error: 'Incorrect password' },
        { status: 401 }
      )
    }

    return NextResponse.json({ success: true })
  } catch (error) {
    console.error('verify-admin error:', error)
    return NextResponse.json(
      { success: false, error: 'Server error during authentication' },
      { status: 500 }
    )
  }
}
