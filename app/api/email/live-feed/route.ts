import { NextResponse } from 'next/server'
import {
  clearLiveFeedRows,
  deleteLiveFeedRow,
  getLiveFeedPage,
  syncLiveFeedFromStalwart,
} from '@/lib/mail/liveFeed'
import { requireEmailSession } from '@/lib/mail/permissions'

export async function GET(req: Request) {
  const authErr = await requireEmailSession()
  if (authErr) return authErr

  try {
    const { searchParams } = new URL(req.url)
    const search = searchParams.get('q') || ''
    const status = searchParams.get('status') || 'all'
    const page = Math.max(1, Number(searchParams.get('page') || 1))
    const limit = Math.min(200, Math.max(10, Number(searchParams.get('limit') || 50)))
    const force = searchParams.get('force') === 'true'

    await syncLiveFeedFromStalwart(force)
    const data = await getLiveFeedPage({ search, status, page, limit })

    return NextResponse.json({
      success: true,
      rows: data.rows,
      total: data.total,
      counts: data.counts,
      page,
      limit,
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
    const clear = searchParams.get('clear')
    if (clear === 'used' || clear === 'all') {
      const deletedCount = await clearLiveFeedRows(clear)
      return NextResponse.json({ success: true, deletedCount })
    }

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
