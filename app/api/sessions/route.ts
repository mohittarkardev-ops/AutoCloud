import { NextResponse } from 'next/server'
import { ObjectId } from 'mongodb'
import clientPromise from '@/lib/mongodb'
import { getAuthRole } from '@/app/actions/auth'

const DB_NAME = 'automation_db'
const COLLECTION = 'portal_sessions'

async function authorizeWorkerOrAdmin(req: Request, bodyHwid?: string): Promise<boolean> {
  const role = await getAuthRole()
  if (role === 'admin') return true

  const hwid = (bodyHwid || req.headers.get('x-hardware-id') || new URL(req.url).searchParams.get('hardwareId') || '').trim()
  if (!hwid) return false

  try {
    const client = await clientPromise
    const device = await client.db(DB_NAME).collection('devices').findOne({
      hardwareId: hwid,
      status: 'approved',
    })
    return Boolean(device)
  } catch {
    return false
  }
}

export async function GET(req: Request) {
  try {
    if (!(await authorizeWorkerOrAdmin(req))) {
      return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 })
    }

    const url = new URL(req.url)
    const id = url.searchParams.get('id')?.trim()
    const col = (await clientPromise).db(DB_NAME).collection(COLLECTION)

    if (id) {
      if (!ObjectId.isValid(id)) {
        return NextResponse.json({ success: false, error: 'Invalid session id' }, { status: 400 })
      }
      const doc = await col.findOne({ _id: new ObjectId(id) })
      if (!doc) {
        return NextResponse.json({ success: false, error: 'Session not found' }, { status: 404 })
      }
      return NextResponse.json({
        success: true,
        session: {
          id: doc._id.toString(),
          portalName: doc.portalName,
          domain: doc.domain,
          origin: doc.origin,
          cookieCount: doc.cookieCount || 0,
          encryptedPayload: doc.encryptedPayload,
          savedBy: doc.savedBy || '',
          updatedAt: doc.updatedAt,
        },
      })
    }

    const docs = await col
      .find({}, { projection: { encryptedPayload: 0 } })
      .sort({ updatedAt: -1 })
      .toArray()

    return NextResponse.json({
      success: true,
      sessions: docs.map((d) => ({
        id: d._id.toString(),
        portalName: String(d.portalName || ''),
        domain: String(d.domain || ''),
        origin: String(d.origin || ''),
        cookieCount: Number(d.cookieCount || 0),
        savedBy: String(d.savedBy || ''),
        updatedAt: d.updatedAt ? new Date(d.updatedAt).toISOString() : new Date().toISOString(),
      })),
    })
  } catch (e) {
    console.error('GET /api/sessions error:', e)
    return NextResponse.json({ success: false, error: 'Failed to load sessions' }, { status: 500 })
  }
}

export async function POST(req: Request) {
  try {
    const body = await req.json().catch(() => ({}))
    if (!(await authorizeWorkerOrAdmin(req, typeof body?.hardwareId === 'string' ? body.hardwareId : ''))) {
      return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 })
    }

    const portalName = String(body?.portalName || '').trim()
    const domain = String(body?.domain || '').trim()
    const origin = String(body?.origin || '').trim()
    const encryptedPayload = String(body?.encryptedPayload || '').trim()
    const cookieCount = Number(body?.cookieCount || 0)
    const savedBy = String(body?.savedBy || '').trim()

    if (!portalName || !encryptedPayload) {
      return NextResponse.json(
        { success: false, error: 'portalName and encryptedPayload are required' },
        { status: 400 }
      )
    }

    const col = (await clientPromise).db(DB_NAME).collection(COLLECTION)
    const now = new Date()
    await col.updateOne(
      { portalName },
      {
        $set: {
          portalName,
          domain,
          origin,
          cookieCount,
          encryptedPayload,
          savedBy,
          updatedAt: now,
        },
        $setOnInsert: { createdAt: now },
      },
      { upsert: true }
    )

    return NextResponse.json({ success: true, portalName })
  } catch (e) {
    console.error('POST /api/sessions error:', e)
    return NextResponse.json({ success: false, error: 'Failed to save session' }, { status: 500 })
  }
}

export async function DELETE(req: Request) {
  try {
    if (!(await authorizeWorkerOrAdmin(req))) {
      return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 })
    }
    const id = new URL(req.url).searchParams.get('id')?.trim() || ''
    if (!ObjectId.isValid(id)) {
      return NextResponse.json({ success: false, error: 'Invalid session id' }, { status: 400 })
    }
    const col = (await clientPromise).db(DB_NAME).collection(COLLECTION)
    const res = await col.deleteOne({ _id: new ObjectId(id) })
    return NextResponse.json({ success: true, deleted: res.deletedCount > 0 })
  } catch (e) {
    console.error('DELETE /api/sessions error:', e)
    return NextResponse.json({ success: false, error: 'Failed to delete session' }, { status: 500 })
  }
}
