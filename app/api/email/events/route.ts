import { listMailboxes, requireEmailSession } from '@/lib/mail/permissions'
import { isStalwartConfigured, openStalwartEventStream } from '@/lib/mail/stalwart'

export const dynamic = 'force-dynamic'

export async function GET(req: Request) {
  const authErr = await requireEmailSession()
  if (authErr) return authErr

  const encoder = new TextEncoder()

  if (!isStalwartConfigured()) {
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode('event: status\ndata: {"connected":false}\n\n'))
        const timer = setInterval(() => {
          controller.enqueue(encoder.encode(': heartbeat\n\n'))
        }, 25000)
        req.signal.addEventListener('abort', () => {
          clearInterval(timer)
          controller.close()
        })
      },
    })
    return new Response(stream, {
      headers: {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache, no-transform',
        'X-Accel-Buffering': 'no',
        Connection: 'keep-alive',
      },
    })
  }

  try {
    const mailboxes = (await listMailboxes()).filter((m) => m.active)
    const upstream = await openStalwartEventStream(mailboxes[0] || null, req.signal)
    if (!upstream.body) {
      throw new Error('Upstream EventSource has no body')
    }
    return new Response(upstream.body, {
      headers: {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache, no-transform',
        'X-Accel-Buffering': 'no',
        Connection: 'keep-alive',
      },
    })
  } catch {
    // Fallback heartbeat stream so the UI can cleanly fall back to periodic refresh
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode('event: status\ndata: {"connected":false}\n\n'))
        const timer = setInterval(() => {
          controller.enqueue(encoder.encode(': heartbeat\n\n'))
        }, 25000)
        req.signal.addEventListener('abort', () => {
          clearInterval(timer)
          controller.close()
        })
      },
    })
    return new Response(stream, {
      headers: {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache, no-transform',
        'X-Accel-Buffering': 'no',
        Connection: 'keep-alive',
      },
    })
  }
}
