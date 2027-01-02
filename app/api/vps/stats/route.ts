import fs from 'fs'
import os from 'os'
import { execFile } from 'child_process'
import { promisify } from 'util'
import { NextResponse } from 'next/server'
import clientPromise from '@/lib/mongodb'
import { purgeUsedOtpEmails } from '@/lib/mail/liveFeed'
import { listMailboxes, requireEmailSession } from '@/lib/mail/permissions'
import { isStalwartConfigured, purgeOlderThanMinutes, queryEmails } from '@/lib/mail/stalwart'

const execFileAsync = promisify(execFile)
export const dynamic = 'force-dynamic'

function readLinuxMemInfo() {
  try {
    const raw = fs.readFileSync('/proc/meminfo', 'utf8')
    const map: Record<string, number> = {}
    for (const line of raw.split('\n')) {
      const m = line.match(/^([^:]+):\s+(\d+)/)
      if (m) map[m[1]] = Number(m[2]) * 1024
    }
    const totalBytes = map.MemTotal || os.totalmem()
    const availableBytes = map.MemAvailable ?? map.MemFree ?? os.freemem()
    const usedBytes = Math.max(0, totalBytes - availableBytes)
    const swapTotalBytes = map.SwapTotal || 0
    const swapFreeBytes = map.SwapFree || 0
    const swapUsedBytes = Math.max(0, swapTotalBytes - swapFreeBytes)
    return { totalBytes, usedBytes, availableBytes, swapTotalBytes, swapUsedBytes }
  } catch {
    const totalBytes = os.totalmem()
    const availableBytes = os.freemem()
    return {
      totalBytes,
      usedBytes: Math.max(0, totalBytes - availableBytes),
      availableBytes,
      swapTotalBytes: 0,
      swapUsedBytes: 0,
    }
  }
}

function readDiskStats() {
  try {
    const target = process.platform === 'win32' ? process.cwd() : '/'
    const st = fs.statfsSync(target)
    const bsize = Number(st.bsize || 4096)
    const totalBytes = Number(st.blocks || 0) * bsize
    const freeBytes = Number(st.bavail || st.bfree || 0) * bsize
    const usedBytes = Math.max(0, totalBytes - freeBytes)
    return { totalBytes, usedBytes, freeBytes }
  } catch {
    return { totalBytes: 0, usedBytes: 0, freeBytes: 0 }
  }
}

async function readTopProcesses() {
  if (process.platform !== 'linux') {
    return [
      {
        pid: process.pid,
        name: 'node (local)',
        rssBytes: process.memoryUsage().rss,
        memPct: 0,
        cpuPct: 0,
      },
    ]
  }
  try {
    const { stdout } = await execFileAsync(
      'ps',
      ['-eo', 'pid,pcpu,pmem,rss,comm', '--sort=-rss'],
      { timeout: 3000 }
    )
    const lines = stdout.trim().split('\n').slice(1, 11)
    return lines
      .map((line) => {
        const parts = line.trim().split(/\s+/)
        if (parts.length < 5) return null
        return {
          pid: Number(parts[0]),
          cpuPct: Number(parts[1]),
          memPct: Number(parts[2]),
          rssBytes: Number(parts[3]) * 1024,
          name: parts.slice(4).join(' '),
        }
      })
      .filter(Boolean)
  } catch {
    return []
  }
}

async function readDockerStalwart() {
  if (process.platform !== 'linux') return null
  try {
    const { stdout } = await execFileAsync(
      'docker',
      ['stats', '--no-stream', '--format', '{{json .}}', 'stalwart-mail'],
      { timeout: 3500 }
    )
    const line = stdout.trim().split('\n')[0]
    if (!line) return null
    const parsed = JSON.parse(line)
    return {
      name: String(parsed.Name || 'stalwart-mail'),
      cpuPerc: String(parsed.CPUPerc || '0%'),
      memUsage: String(parsed.MemUsage || ''),
      memPerc: String(parsed.MemPerc || '0%'),
      blockIO: String(parsed.BlockIO || ''),
      pids: String(parsed.PIDs || ''),
    }
  } catch {
    return null
  }
}

async function readPm2Status() {
  if (process.platform !== 'linux') return null
  try {
    const { stdout } = await execFileAsync('pm2', ['jlist'], { timeout: 3000 })
    const arr = JSON.parse(stdout)
    if (!Array.isArray(arr)) return null
    return arr.map((p) => ({
      name: String(p.name || ''),
      status: String(p.pm2_env?.status || 'unknown'),
      restarts: Number(p.pm2_env?.restart_time || 0),
      uptimeMs: p.pm2_env?.pm_uptime ? Math.max(0, Date.now() - Number(p.pm2_env.pm_uptime)) : 0,
    }))
  } catch {
    return null
  }
}

async function checkCleanupCron() {
  if (process.platform !== 'linux') return null
  try {
    const { stdout } = await execFileAsync('crontab', ['-l'], { timeout: 2000 })
    return stdout.includes('/api/email/cleanup-used')
  } catch {
    return false
  }
}

export async function GET() {
  const authErr = await requireEmailSession({ adminOnly: true })
  if (authErr) return authErr

  try {
    const mem = readLinuxMemInfo()
    const disk = readDiskStats()
    const [processes, docker, pm2, cronActive, mongoStats, mailCounts] = await Promise.all([
      readTopProcesses(),
      readDockerStalwart(),
      readPm2Status(),
      checkCleanupCron(),
      (async () => {
        try {
          const db = (await clientPromise).db('automation_db')
          const cutoff = new Date(Date.now() - 60_000)
          const [feedDocs, onlineDevices, totalDevices] = await Promise.all([
            db.collection('live_otp_feed').estimatedDocumentCount(),
            db.collection('devices').countDocuments({ lastSeen: { $gte: cutoff } }),
            db.collection('devices').estimatedDocumentCount(),
          ])
          return { feedDocs, onlineDevices, totalDevices }
        } catch {
          return { feedDocs: 0, onlineDevices: 0, totalDevices: 0 }
        }
      })(),
      (async () => {
        if (!isStalwartConfigured()) return { inbox: 0, trash: 0, junk: 0 }
        try {
          const mbs = (await listMailboxes()).filter((m) => m.active)
          const primary = mbs[0]
          if (!primary) return { inbox: 0, trash: 0, junk: 0 }
          const res = await queryEmails(primary, { limit: 1, includeCounts: true })
          return {
            inbox: res.counts.inbox.total,
            trash: res.counts.trash.total,
            junk: res.counts.junk.total,
          }
        } catch {
          return { inbox: -1, trash: 0, junk: 0 }
        }
      })(),
    ])

    return NextResponse.json({
      success: true,
      serverTime: new Date().toISOString(),
      hostname: os.hostname(),
      platform: `${os.type()} ${os.release()}`,
      uptimeSec: os.uptime(),
      cpuCount: os.cpus().length,
      loadAvg: os.loadavg(),
      nodeRssBytes: process.memoryUsage().rss,
      mem,
      disk,
      processes,
      docker,
      pm2,
      cronActive,
      mongo: mongoStats,
      mail: mailCounts,
    })
  } catch (e) {
    console.error('GET /api/vps/stats error:', e)
    return NextResponse.json({ success: false, message: 'Failed to collect VPS metrics' }, { status: 500 })
  }
}

export async function POST(req: Request) {
  const authErr = await requireEmailSession({ adminOnly: true })
  if (authErr) return authErr

  try {
    const body = await req.json().catch(() => ({}))
    const action = String(body?.action || '')

    if (action === 'cleanup_mail') {
      const hours = Math.max(0, Number(body?.maxAgeHours ?? 2))
      const otpRes = await purgeUsedOtpEmails(5)
      let oldDeleted = 0
      let hasMore = false
      if (isStalwartConfigured()) {
        const mailboxes = (await listMailboxes()).filter((m) => m.active)
        for (const mb of mailboxes) {
          for (const role of ['inbox', 'trash', 'junk'] as const) {
            try {
              const r = await purgeOlderThanMinutes(mb, Math.round(hours * 60), role, 20)
              oldDeleted += r.deleted
              if (r.hasMore) hasMore = true
            } catch {
              // isolate per mailbox
            }
          }
        }
      }
      return NextResponse.json({ success: true, ...otpRes, oldDeleted, hasMore })
    }

    if (action === 'prune_feed') {
      const db = (await clientPromise).db('automation_db')
      const cutoff2h = new Date(Date.now() - 2 * 60 * 60 * 1000)
      const res = await db.collection('live_otp_feed').deleteMany({ updatedAt: { $lt: cutoff2h } })
      return NextResponse.json({ success: true, deletedDocs: res.deletedCount })
    }

    if (action === 'restart_stalwart') {
      if (process.platform !== 'linux') {
        return NextResponse.json({ success: false, message: 'Only available on Linux VPS' }, { status: 400 })
      }
      await execFileAsync('docker', ['restart', 'stalwart-mail'], { timeout: 20_000 })
      return NextResponse.json({ success: true, message: 'Stalwart mail container restarted cleanly.' })
    }

    return NextResponse.json({ success: false, message: 'Unknown action' }, { status: 400 })
  } catch (e) {
    return NextResponse.json(
      { success: false, message: e instanceof Error ? e.message : 'Action failed' },
      { status: 500 }
    )
  }
}
