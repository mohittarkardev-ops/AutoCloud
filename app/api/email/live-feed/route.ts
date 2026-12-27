import { NextResponse } from 'next/server'
import {
  deleteLiveFeedRow,
  getLiveFeedRows,
  syncLiveFeedFromStalwart,
} from '@/lib/mail/liveFeed'
import { requireEmailSession } from '@/lib/mail/permissions'

export async function GET(req: Request) {
  const authErr = await requireEmailSession()
  if (authErr) return authErr

  try {
    const { searchParams } = new URL(req.url)
    const search = searchParams.get('q') || ''
    const force = searchParams.get('force') === 'true'

    await syncLiveFeedFromStalwart(force)
    const rows = await getLiveFeedRows(search)

    return NextResponse.json({
      success: true,
      rows,
      serverTime: new Date().toISOString(),
    })
  } catch (e) {
    console.error('GET /api/email/live-feed error:', e)
    return NextResponse.json(
      { success: false, message: e instanceof Error ? e.message : 'Failed to load live feed' },
      { status: 500 }
    )
  }
}

export async function DELETE(req: Request) {
  const authErr = await requireEmailSession()
  if (authErr) return authErr

  try {
    const { searchParams } = new URL(req.url)
    const reg = searchParams.get('reg') || ''
    if (!reg) {
      return NextResponse.json({ success: false, message: 'reg is required' }, { status: 400 })
    }
    const deleted = await deleteLiveFeedRow(reg)
    return NextResponse.json({ success: deleted })
  } catch (e) {
    console.error('DELETE /api/email/live-feed error:', e)
    return NextResponse.json({ success: false, message: 'Delete failed' }, { status: 500 })
  }
}
