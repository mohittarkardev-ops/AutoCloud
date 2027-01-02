'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  Check,
  CheckCircle2,
  Clipboard,
  Cpu,
  Database,
  Globe,
  HardDrive,
  Mail,
  RefreshCw,
  RotateCw,
  Server,
  Sparkles,
  Terminal,
  Trash2,
} from 'lucide-react'

interface VpsStats {
  serverTime: string
  hostname: string
  platform: string
  uptimeSec: number
  cpuCount: number
  loadAvg: [number, number, number]
  nodeRssBytes: number
  mem: {
    totalBytes: number
    usedBytes: number
    availableBytes: number
    swapTotalBytes: number
    swapUsedBytes: number
  }
  disk: {
    totalBytes: number
    usedBytes: number
    freeBytes: number
  }
  processes: Array<{
    pid: number
    name: string
    rssBytes: number
    memPct: number
    cpuPct: number
  }>
  docker: {
    name: string
    cpuPerc: string
    memUsage: string
    memPerc: string
    blockIO: string
    pids: string
  } | null
  pm2: Array<{
    name: string
    status: string
    restarts: number
    uptimeMs: number
  }> | null
  cronActive: boolean | null
  mongo: {
    feedDocs: number
  }
  mail: {
    inbox: number
    trash: number
    junk: number
  }
}

type ViewMode = 'simple' | 'tech'

const fmtGb = (b: number) => `${(b / 1024 ** 3).toFixed(2)} GB`
const fmtMb = (b: number) => `${(b / 1024 ** 2).toFixed(0)} MB`
const fmtUptime = (sec: number) => {
  const d = Math.floor(sec / 86400)
  const h = Math.floor((sec % 86400) / 3600)
  const m = Math.floor((sec % 3600) / 60)
  return d > 0 ? `${d}d ${h}h ${m}m` : `${h}h ${m}m`
}

function DonutGauge({
  pct,
  color,
  trackColor = '#E7EFEA',
  label,
  sublabel,
}: {
  pct: number
  color: string
  trackColor?: string
  label: string
  sublabel: string
}) {
  const clamped = Math.max(0, Math.min(100, pct))
  const r = 34
  const c = 2 * Math.PI * r
  const offset = c - (clamped / 100) * c
  return (
    <div className="flex items-center gap-4">
      <div className="relative w-20 h-20 shrink-0">
        <svg viewBox="0 0 84 84" className="w-full h-full -rotate-90">
          <circle cx="42" cy="42" r={r} fill="none" stroke={trackColor} strokeWidth="9" />
          <circle
            cx="42"
            cy="42"
            r={r}
            fill="none"
            stroke={color}
            strokeWidth="9"
            strokeLinecap="round"
            strokeDasharray={c}
            strokeDashoffset={offset}
            className="transition-all duration-500"
          />
        </svg>
        <div className="absolute inset-0 flex items-center justify-center">
          <span className="text-sm font-bold text-foreground">{clamped}%</span>
        </div>
      </div>
      <div className="min-w-0">
        <div className="text-base font-semibold text-foreground truncate">{label}</div>
        <div className="text-xs text-muted-foreground mt-0.5">{sublabel}</div>
      </div>
    </div>
  )
}

function AreaTrendChart({
  title,
  subtitle,
  values,
  unit,
  color,
  maxScale = 100,
}: {
  title: string
  subtitle: string
  values: number[]
  unit: string
  color: string
  maxScale?: number
}) {
  const pts = values.length > 0 ? values : [0]
  const w = 360
  const h = 110
  const padX = 8
  const padY = 12
  const innerW = w - padX * 2
  const innerH = h - padY * 2
  const topVal = Math.max(maxScale, ...pts, 1)

  const coords = pts.map((v, i) => {
    const x = pts.length === 1 ? w / 2 : padX + (i / (pts.length - 1)) * innerW
    const y = padY + innerH - (Math.max(0, v) / topVal) * innerH
    return { x, y }
  })

  const linePath =
    coords.length === 1
      ? `M ${padX} ${coords[0].y} L ${w - padX} ${coords[0].y}`
      : coords.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(' ')

  const areaPath = `${linePath} L ${(coords[coords.length - 1]?.x ?? w - padX).toFixed(1)} ${h - padY} L ${(coords[0]?.x ?? padX).toFixed(1)} ${h - padY} Z`
  const gradId = `grad-${title.replace(/[^a-z0-9]/gi, '')}`
  const latest = pts[pts.length - 1] ?? 0
  const peak = Math.max(...pts)

  return (
    <div className="rounded-3xl bg-card border border-border p-5 space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h4 className="text-sm font-semibold text-foreground">{title}</h4>
          <p className="text-xs text-muted-foreground">{subtitle}</p>
        </div>
        <div className="text-right">
          <span className="text-lg font-bold text-foreground">
            {latest}
            {unit}
          </span>
          <div className="text-[11px] text-muted-foreground">
            Peak: {peak}
            {unit}
          </div>
        </div>
      </div>

      <div className="w-full overflow-hidden">
        <svg viewBox={`0 0 ${w} ${h}`} className="w-full h-28" preserveAspectRatio="none">
          <defs>
            <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={color} stopOpacity="0.28" />
              <stop offset="100%" stopColor={color} stopOpacity="0.02" />
            </linearGradient>
          </defs>
          {[0.25, 0.5, 0.75].map((g) => (
            <line
              key={g}
              x1={padX}
              x2={w - padX}
              y1={padY + innerH * g}
              y2={padY + innerH * g}
              stroke="#E5ECE8"
              strokeDasharray="3 3"
              strokeWidth="1"
            />
          ))}
          <path d={areaPath} fill={`url(#${gradId})`} />
          <path d={linePath} fill="none" stroke={color} strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
          {coords.map((p, i) => (
            <circle
              key={i}
              cx={p.x}
              cy={p.y}
              r={i === coords.length - 1 ? 4 : 2}
              fill={i === coords.length - 1 ? color : '#FFFFFF'}
              stroke={color}
              strokeWidth="1.8"
            />
          ))}
        </svg>
      </div>
      <div className="flex items-center justify-between text-[11px] text-muted-foreground">
        <span>{pts.length} sample{pts.length === 1 ? '' : 's'} (live)</span>
        <span>Updated every 10s</span>
      </div>
    </div>
  )
}

export function VpsMonitorClient() {
  const [viewMode, setViewMode] = useState<ViewMode>('simple')
  const [stats, setStats] = useState<VpsStats | null>(null)
  const [ramHistory, setRamHistory] = useState<number[]>([])
  const [cpuHistory, setCpuHistory] = useState<number[]>([])
  const [loading, setLoading] = useState(true)
  const [livePoll, setLivePoll] = useState(true)
  const [busyAction, setBusyAction] = useState<string | null>(null)
  const [purgeHours, setPurgeHours] = useState<number>(2)
  const [actionMsg, setActionMsg] = useState<string | null>(null)
  const [copiedSnapshot, setCopiedSnapshot] = useState(false)

  useEffect(() => {
    try {
      const saved = localStorage.getItem('autocloud_vps_view')
      if (saved === 'simple' || saved === 'tech') setViewMode(saved)
    } catch {
      // ignore storage errors
    }
  }, [])

  const switchView = (mode: ViewMode) => {
    setViewMode(mode)
    try {
      localStorage.setItem('autocloud_vps_view', mode)
    } catch {
      // ignore
    }
  }

  const fetchStats = useCallback(async () => {
    try {
      const res = await fetch('/api/vps/stats', { cache: 'no-store' })
      if (res.ok) {
        const data = await res.json()
        if (data.success) {
          setStats(data)
          if (data.mem?.totalBytes > 0) {
            const pct = Math.round((data.mem.usedBytes / data.mem.totalBytes) * 100)
            setRamHistory((prev) => [...prev.slice(-19), pct])
          }
          if (Array.isArray(data.loadAvg) && data.cpuCount > 0) {
            const loadPct = Math.min(100, Math.round((data.loadAvg[0] / data.cpuCount) * 100))
            setCpuHistory((prev) => [...prev.slice(-19), loadPct])
          }
        }
      }
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    fetchStats()
  }, [fetchStats])

  useEffect(() => {
    if (!livePoll) return
    const id = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return
      fetchStats()
    }, 10000)
    return () => clearInterval(id)
  }, [livePoll, fetchStats])

  const runCleanup = async (hours = purgeHours) => {
    setBusyAction('cleanup')
    setActionMsg(`Cleaning emails older than ${hours < 1 ? `${hours * 60}m` : `${hours}h`}...`)
    try {
      let totalDeleted = 0
      for (let i = 0; i < 15; i++) {
        const res = await fetch('/api/vps/stats', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'cleanup_mail', maxAgeHours: hours }),
        })
        const data = await res.json()
        if (!res.ok || !data.success) {
          setActionMsg(data.message || 'Cleanup failed')
          return
        }
        totalDeleted += Number(data.oldDeleted || 0) + Number(data.purgedEmails || 0)
        if (!data.hasMore) break
      }
      setActionMsg(`Cleanup done: permanently removed ${totalDeleted.toLocaleString()} emails.`)
      await fetchStats()
    } finally {
      setBusyAction(null)
    }
  }

  const runPruneFeed = async () => {
    setBusyAction('prune')
    setActionMsg('Trimming old Live Feed database rows (>2h)...')
    try {
      const res = await fetch('/api/vps/stats', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'prune_feed' }),
      })
      const data = await res.json()
      setActionMsg(
        res.ok && data.success
          ? `Removed ${(data.deletedDocs ?? 0).toLocaleString()} old database rows.`
          : data.message || 'Prune failed'
      )
      await fetchStats()
    } finally {
      setBusyAction(null)
    }
  }

  const restartStalwart = async () => {
    if (!window.confirm('Restart the Stalwart mail container? It takes ~2 seconds and frees cached memory.')) {
      return
    }
    setBusyAction('restart_stalwart')
    setActionMsg('Restarting Stalwart mail server...')
    try {
      const res = await fetch('/api/vps/stats', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'restart_stalwart' }),
      })
      const data = await res.json()
      setActionMsg(data.message || (res.ok ? 'Restarted.' : 'Restart failed'))
      setTimeout(() => fetchStats(), 2500)
    } finally {
      setBusyAction(null)
    }
  }

  const copyDiagnosticSnapshot = async () => {
    if (!stats) return
    const lines = [
      `AutoCloud VPS Snapshot (${new Date(stats.serverTime).toLocaleString()})`,
      `Host: ${stats.hostname} | Uptime: ${fmtUptime(stats.uptimeSec)} | Cores: ${stats.cpuCount} | Load: ${stats.loadAvg.map((v) => v.toFixed(2)).join(', ')}`,
      `RAM: ${fmtGb(stats.mem.usedBytes)} / ${fmtGb(stats.mem.totalBytes)} (Avail: ${fmtGb(stats.mem.availableBytes)}) | Swap: ${fmtGb(stats.mem.swapUsedBytes)} / ${fmtGb(stats.mem.swapTotalBytes)}`,
      `Disk: ${fmtGb(stats.disk.usedBytes)} / ${fmtGb(stats.disk.totalBytes)} (Free: ${fmtGb(stats.disk.freeBytes)})`,
      `Next.js RSS: ${fmtMb(stats.nodeRssBytes)} | Feed Docs: ${stats.mongo.feedDocs}`,
      `Stalwart Inbox: ${stats.mail.inbox} | Trash: ${stats.mail.trash} | Junk: ${stats.mail.junk} | 5m Cron: ${stats.cronActive ? 'Active' : 'Missing'}`,
      stats.docker ? `Docker stalwart-mail: RAM=${stats.docker.memUsage} (${stats.docker.memPerc}) CPU=${stats.docker.cpuPerc} IO=${stats.docker.blockIO}` : '',
      `Top Processes:\n${stats.processes.slice(0, 6).map((p) => `  - ${p.name} (pid ${p.pid}): ${fmtMb(p.rssBytes)} (${p.memPct}%) cpu=${p.cpuPct}%`).join('\n')}`,
    ].filter(Boolean)
    try {
      await navigator.clipboard.writeText(lines.join('\n'))
      setCopiedSnapshot(true)
      setTimeout(() => setCopiedSnapshot(false), 2000)
    } catch {
      // ignore clipboard errors
    }
  }

  const memPct = stats && stats.mem.totalBytes > 0
    ? Math.round((stats.mem.usedBytes / stats.mem.totalBytes) * 100)
    : 0
  const swapPct = stats && stats.mem.swapTotalBytes > 0
    ? Math.round((stats.mem.swapUsedBytes / stats.mem.swapTotalBytes) * 100)
    : 0
  const diskPct = stats && stats.disk.totalBytes > 0
    ? Math.round((stats.disk.usedBytes / stats.disk.totalBytes) * 100)
    : 0
  const cpuPct = stats && stats.cpuCount > 0
    ? Math.min(100, Math.round((stats.loadAvg[0] / stats.cpuCount) * 100))
    : 0
  const mailLoadPct = stats && stats.mail.inbox >= 0
    ? Math.min(100, Math.round((stats.mail.inbox / 60000) * 100))
    : 0

  // Plain-English health assessment for Simple View
  const health = useMemo(() => {
    if (!stats) return { level: 'good' as const, title: 'Checking...', summary: '', tips: [] as Array<{ text: string; action?: () => void; btnLabel?: string }> }
    const tips: Array<{ text: string; action?: () => void; btnLabel?: string }> = []
    let level: 'good' | 'warn' | 'bad' = 'good'

    if (memPct >= 88 || swapPct >= 75) {
      level = 'bad'
      tips.push({
        text: 'Server memory is very full. Clean old emails to free up speed immediately.',
        action: () => runCleanup(2),
        btnLabel: 'Clean Old Emails',
      })
    } else if (memPct >= 74 || stats.mail.inbox > 45000) {
      level = 'warn'
      tips.push({
        text: `Mail server is holding ${stats.mail.inbox.toLocaleString()} recent emails, using extra memory.`,
        action: () => runCleanup(2),
        btnLabel: 'Clean Old Emails',
      })
    }

    if (stats.mongo.feedDocs > 50000) {
      if (level === 'good') level = 'warn'
      tips.push({
        text: `Database has ${stats.mongo.feedDocs.toLocaleString()} old tracking entries that can be trimmed safely.`,
        action: runPruneFeed,
        btnLabel: 'Trim Database',
      })
    }

    if (diskPct >= 85) {
      level = 'bad'
      tips.push({ text: `Server hard drive is ${diskPct}% full (${fmtGb(stats.disk.freeBytes)} left).` })
    }

    if (stats.cronActive === false) {
      if (level === 'good') level = 'warn'
      tips.push({ text: 'Automatic 5-minute email cleanup schedule is not detected on the server.' })
    }

    const title =
      level === 'good'
        ? 'Everything is Running Smoothly'
        : level === 'warn'
        ? 'Server is Busy — Quick Cleanup Recommended'
        : 'High Server Load — Action Needed'

    const summary =
      level === 'good'
        ? `Plenty of breathing room: ${fmtGb(stats.mem.availableBytes)} memory free and ${fmtGb(stats.disk.freeBytes)} storage free.`
        : `Memory is at ${memPct}% (${fmtGb(stats.mem.availableBytes)} free) with ${stats.mail.inbox >= 0 ? stats.mail.inbox.toLocaleString() : '—'} emails in Inbox.`

    return { level, title, summary, tips }
  }, [stats, memPct, swapPct, diskPct])

  return (
    <div className="space-y-6">
      {/* Header + View Switch */}
      <header className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-2xl sm:text-3xl font-medium tracking-tight text-foreground flex items-center gap-2.5">
            <Server className="text-primary shrink-0" size={26} />
            <span className="truncate">VPS Health Monitor</span>
          </h2>
          <p className="text-xs text-muted-foreground mt-1 truncate">
            {stats ? `${stats.hostname} · Online for ${fmtUptime(stats.uptimeSec)}` : 'Loading server health...'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Simple vs Technical Toggle */}
          <div className="inline-flex rounded-full bg-card border border-border p-1">
            <button
              type="button"
              onClick={() => switchView('simple')}
              className={`inline-flex items-center gap-1.5 px-3 sm:px-3.5 py-1.5 rounded-full text-xs font-medium transition ${
                viewMode === 'simple'
                  ? 'bg-primary text-primary-foreground shadow-sm'
                  : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              <Sparkles size={13} />
              Simple View
            </button>
            <button
              type="button"
              onClick={() => switchView('tech')}
              className={`inline-flex items-center gap-1.5 px-3 sm:px-3.5 py-1.5 rounded-full text-xs font-medium transition ${
                viewMode === 'tech'
                  ? 'bg-primary text-primary-foreground shadow-sm'
                  : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              <Terminal size={13} />
              Technical View
            </button>
          </div>

          <button
            type="button"
            onClick={() => setLivePoll((v) => !v)}
            className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full text-xs font-medium border transition ${
              livePoll
                ? 'bg-[#E8F5EE] text-[#1F8A5B] border-[#CBE8D8]'
                : 'bg-card text-muted-foreground border-border'
            }`}
          >
            <Activity size={13} />
            {livePoll ? 'Live 10s' : 'Paused'}
          </button>

          <button
            type="button"
            onClick={fetchStats}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full bg-primary text-primary-foreground text-xs font-medium hover:opacity-90"
          >
            <RefreshCw size={13} />
            Refresh
          </button>
        </div>
      </header>

      {actionMsg && (
        <div className="rounded-2xl bg-[#E8F5EE] border border-[#CBE8D8] px-4 py-2.5 text-xs font-medium text-[#1F8A5B]">
          {actionMsg}
        </div>
      )}

      {loading && !stats ? (
        <div className="rounded-3xl bg-card border border-border p-12 text-center text-sm text-muted-foreground">
          Checking server health...
        </div>
      ) : stats && viewMode === 'simple' ? (
        /* ══════════════════════════════════════════════════
           SIMPLE VIEW — Visual Gauges, Charts & Plain-English Map
           ══════════════════════════════════════════════════ */
        <div className="space-y-5">
          {/* 1. Overall Status Banner */}
          <div
            className={`rounded-3xl border p-5 sm:p-6 flex flex-col md:flex-row md:items-center justify-between gap-4 ${
              health.level === 'good'
                ? 'bg-[#E8F5EE] border-[#CBE8D8] text-[#135E3D]'
                : health.level === 'warn'
                ? 'bg-[#FDF4E3] border-[#F6E1B8] text-[#8C5609]'
                : 'bg-[#FDEDED] border-[#F6CFCF] text-[#9E2428]'
            }`}
          >
            <div className="flex items-start gap-3.5">
              {health.level === 'good' ? (
                <CheckCircle2 size={28} className="shrink-0 mt-0.5 text-[#1F8A5B]" />
              ) : (
                <AlertTriangle size={28} className="shrink-0 mt-0.5" />
              )}
              <div>
                <h3 className="text-lg sm:text-xl font-semibold">{health.title}</h3>
                <p className="text-xs sm:text-sm opacity-90 mt-1">{health.summary}</p>
              </div>
            </div>
            <button
              type="button"
              disabled={Boolean(busyAction)}
              onClick={() => runCleanup(2)}
              className="shrink-0 self-start md:self-center inline-flex items-center gap-2 px-5 py-2.5 rounded-full bg-white text-foreground text-xs font-semibold shadow-sm hover:opacity-90 disabled:opacity-50"
            >
              <Trash2 size={14} className="text-[#E5484D]" />
              {busyAction === 'cleanup' ? 'Cleaning...' : 'Clean Old Emails'}
            </button>
          </div>

          {/* 2. Four Visual Ring-Gauge Cards */}
          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
            <div className="rounded-3xl bg-card border border-border p-5 space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">Server Memory</span>
                <span className={`text-[11px] font-semibold px-2 py-0.5 rounded-full ${
                  memPct >= 85 ? 'bg-[#FDEDED] text-[#E5484D]' : memPct >= 74 ? 'bg-[#FDF4E3] text-[#D98A1C]' : 'bg-[#E8F5EE] text-[#1F8A5B]'
                }`}>
                  {memPct >= 85 ? 'Full' : memPct >= 74 ? 'Busy' : 'Healthy'}
                </span>
              </div>
              <DonutGauge
                pct={memPct}
                color={memPct >= 85 ? '#E5484D' : memPct >= 74 ? '#D98A1C' : '#1F8A5B'}
                label={`${fmtGb(stats.mem.availableBytes)} Free`}
                sublabel={`Using ${fmtGb(stats.mem.usedBytes)} of ${fmtGb(stats.mem.totalBytes)}`}
              />
            </div>

            <div className="rounded-3xl bg-card border border-border p-5 space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">Server Speed</span>
                <span className={`text-[11px] font-semibold px-2 py-0.5 rounded-full ${
                  cpuPct >= 85 ? 'bg-[#FDEDED] text-[#E5484D]' : cpuPct >= 65 ? 'bg-[#FDF4E3] text-[#D98A1C]' : 'bg-[#E8F5EE] text-[#1F8A5B]'
                }`}>
                  {cpuPct >= 85 ? 'Heavy' : cpuPct >= 65 ? 'Moderate' : 'Fast'}
                </span>
              </div>
              <DonutGauge
                pct={cpuPct}
                color={cpuPct >= 85 ? '#E5484D' : cpuPct >= 65 ? '#D98A1C' : '#1F8A5B'}
                label={`${stats.cpuCount} CPU Cores`}
                sublabel={cpuPct >= 75 ? 'Working hard right now' : 'Running smoothly'}
              />
            </div>

            <div className="rounded-3xl bg-card border border-border p-5 space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">Mail Capacity</span>
                <span className={`text-[11px] font-semibold px-2 py-0.5 rounded-full ${
                  stats.mail.inbox < 0 ? 'bg-[#FDEDED] text-[#E5484D]' : stats.mail.inbox > 45000 ? 'bg-[#FDF4E3] text-[#D98A1C]' : 'bg-[#E8F5EE] text-[#1F8A5B]'
                }`}>
                  {stats.mail.inbox < 0 ? 'Check' : stats.mail.inbox > 45000 ? 'Busy' : 'Clean'}
                </span>
              </div>
              <DonutGauge
                pct={mailLoadPct}
                color={stats.mail.inbox > 45000 ? '#D98A1C' : '#1F8A5B'}
                label={stats.mail.inbox >= 0 ? `${stats.mail.inbox.toLocaleString()} Mails` : 'Unavailable'}
                sublabel={`Auto-Clean: ${stats.cronActive ? 'Every 5 min' : 'Off'}`}
              />
            </div>

            <div className="rounded-3xl bg-card border border-border p-5 space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">Storage Space</span>
                <span className={`text-[11px] font-semibold px-2 py-0.5 rounded-full ${
                  diskPct >= 85 ? 'bg-[#FDEDED] text-[#E5484D]' : 'bg-[#E8F5EE] text-[#1F8A5B]'
                }`}>
                  {100 - diskPct}% Free
                </span>
              </div>
              <DonutGauge
                pct={diskPct}
                color={diskPct >= 85 ? '#E5484D' : '#1F8A5B'}
                label={`${fmtGb(stats.disk.freeBytes)} Free`}
                sublabel={`${fmtGb(stats.disk.usedBytes)} used of ${fmtGb(stats.disk.totalBytes)}`}
              />
            </div>
          </div>

          {/* 3. Live Trend Charts */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <AreaTrendChart
              title="Memory Usage Trend"
              subtitle="Lower % means more breathing room for emails & dashboard"
              values={ramHistory}
              unit="%"
              color="#1F8A5B"
              maxScale={100}
            />
            <AreaTrendChart
              title="Server Workload Trend"
              subtitle="Shows how busy the processor is right now"
              values={cpuHistory}
              unit="%"
              color="#0EA5E9"
              maxScale={100}
            />
          </div>

          {/* 4. Visual System Health Diagram */}
          <div className="rounded-3xl bg-card border border-border p-5 sm:p-6 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold text-foreground">How AutoCloud Services Are Doing</h3>
                <p className="text-xs text-muted-foreground">Live status of every part of your system</p>
              </div>
              <span className="text-xs text-muted-foreground">Uptime: <b>{fmtUptime(stats.uptimeSec)}</b></span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 items-stretch">
              <div className="rounded-2xl bg-muted/40 border border-border p-4 flex items-center justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0">
                  <div className="w-10 h-10 rounded-xl bg-[#E8F5EE] text-[#1F8A5B] flex items-center justify-center shrink-0">
                    <Globe size={18} />
                  </div>
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-foreground truncate">Web Dashboard</div>
                    <div className="text-[11px] text-muted-foreground">Online &amp; fast</div>
                  </div>
                </div>
                <ArrowRight size={14} className="hidden lg:block text-muted-foreground shrink-0" />
              </div>

              <div className="rounded-2xl bg-muted/40 border border-border p-4 flex items-center justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0">
                  <div className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${
                    stats.mail.inbox < 0 ? 'bg-[#FDEDED] text-[#E5484D]' : 'bg-[#E8F5EE] text-[#1F8A5B]'
                  }`}>
                    <Mail size={18} />
                  </div>
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-foreground truncate">OTP &amp; Link Mail</div>
                    <div className="text-[11px] text-muted-foreground">
                      {stats.mail.inbox >= 0 ? `${stats.mail.inbox.toLocaleString()} waiting` : 'Check mail'}
                    </div>
                  </div>
                </div>
                <ArrowRight size={14} className="hidden lg:block text-muted-foreground shrink-0" />
              </div>

              <div className="rounded-2xl bg-muted/40 border border-border p-4 flex items-center justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0">
                  <div className="w-10 h-10 rounded-xl bg-[#E8F5EE] text-[#1F8A5B] flex items-center justify-center shrink-0">
                    <Database size={18} />
                  </div>
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-foreground truncate">Cloud Database</div>
                    <div className="text-[11px] text-muted-foreground">{stats.mongo.feedDocs.toLocaleString()} recent logs</div>
                  </div>
                </div>
                <ArrowRight size={14} className="hidden lg:block text-muted-foreground shrink-0" />
              </div>

              <div className="rounded-2xl bg-muted/40 border border-border p-4 flex items-center gap-3">
                <div className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${
                  diskPct >= 85 ? 'bg-[#FDEDED] text-[#E5484D]' : 'bg-[#E8F5EE] text-[#1F8A5B]'
                }`}>
                  <HardDrive size={18} />
                </div>
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-foreground truncate">Server Storage</div>
                  <div className="text-[11px] text-muted-foreground">{fmtGb(stats.disk.freeBytes)} available</div>
                </div>
              </div>
            </div>
          </div>

          {/* 5. Plain-English Recommendations */}
          {health.tips.length > 0 && (
            <div className="rounded-3xl bg-card border border-border p-5 space-y-3">
              <h3 className="text-sm font-semibold text-foreground">Recommended Actions</h3>
              <div className="space-y-2.5">
                {health.tips.map((tip, idx) => (
                  <div key={idx} className="flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-muted/40 px-4 py-3">
                    <p className="text-xs text-foreground">{tip.text}</p>
                    {tip.action && (
                      <button
                        type="button"
                        disabled={Boolean(busyAction)}
                        onClick={tip.action}
                        className="px-3.5 py-1.5 rounded-full bg-primary text-primary-foreground text-xs font-medium hover:opacity-90 disabled:opacity-50"
                      >
                        {tip.btnLabel}
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      ) : stats && (
        /* ══════════════════════════════════════════════════
           TECHNICAL VIEW — Full Telemetry, Controls & Snapshot
           ══════════════════════════════════════════════════ */
        <>
          <div className="rounded-3xl bg-card border border-border p-4 flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-medium text-muted-foreground mr-1">Purge emails older than:</span>
              {[0.5, 2, 6, 24].map((h) => (
                <button
                  key={h}
                  type="button"
                  onClick={() => setPurgeHours(h)}
                  className={`px-3 py-1.5 rounded-full text-xs font-medium border transition ${
                    purgeHours === h
                      ? 'bg-primary text-primary-foreground border-primary'
                      : 'bg-background text-muted-foreground border-border hover:text-foreground'
                  }`}
                >
                  {h < 1 ? `${h * 60}m` : `${h}h`}
                </button>
              ))}
              <button
                type="button"
                disabled={Boolean(busyAction)}
                onClick={() => runCleanup(purgeHours)}
                className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-full border border-[#F6CFCF] bg-[#FDEDED] text-[#E5484D] text-xs font-semibold hover:opacity-90 disabled:opacity-50"
              >
                <Trash2 size={13} />
                {busyAction === 'cleanup' ? 'Purging...' : `Purge >${purgeHours < 1 ? `${purgeHours * 60}m` : `${purgeHours}h`}`}
              </button>
              <button
                type="button"
                disabled={Boolean(busyAction)}
                onClick={runPruneFeed}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full border border-border bg-background text-foreground text-xs font-medium hover:bg-accent disabled:opacity-50"
              >
                <Database size={13} />
                {busyAction === 'prune' ? 'Pruning...' : 'Prune Feed DB (>2h)'}
              </button>
              <button
                type="button"
                disabled={Boolean(busyAction)}
                onClick={restartStalwart}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full border border-[#F6E1B8] bg-[#FDF4E3] text-[#8C5609] text-xs font-semibold hover:opacity-90 disabled:opacity-50"
              >
                <RotateCw size={13} />
                {busyAction === 'restart_stalwart' ? 'Restarting...' : 'Restart Stalwart'}
              </button>
            </div>

            <button
              type="button"
              onClick={copyDiagnosticSnapshot}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full border border-border bg-background text-xs font-medium text-foreground hover:bg-accent"
            >
              {copiedSnapshot ? <Check size={13} className="text-[#1F8A5B]" /> : <Clipboard size={13} />}
              {copiedSnapshot ? 'Snapshot Copied!' : 'Copy Diagnostic Snapshot'}
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
            <div className="rounded-3xl bg-card border border-border p-5 space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">Memory (RAM)</span>
                <span className={`text-xs font-bold px-2.5 py-0.5 rounded-full ${
                  memPct >= 85 ? 'bg-[#FDEDED] text-[#E5484D]' : memPct >= 70 ? 'bg-[#FDF4E3] text-[#D98A1C]' : 'bg-[#E8F5EE] text-[#1F8A5B]'
                }`}>{memPct}%</span>
              </div>
              <div className="text-2xl font-semibold text-foreground">
                {fmtGb(stats.mem.usedBytes)} <span className="text-xs font-normal text-muted-foreground">/ {fmtGb(stats.mem.totalBytes)}</span>
              </div>
              <div className="h-2 rounded-full bg-muted overflow-hidden">
                <div className={`h-full rounded-full ${memPct >= 85 ? 'bg-[#E5484D]' : memPct >= 70 ? 'bg-[#D98A1C]' : 'bg-primary'}`} style={{ width: `${Math.min(100, memPct)}%` }} />
              </div>
              {ramHistory.length > 1 && (
                <div className="flex items-end gap-1 h-7 pt-1" title="Recent RAM % trend">
                  {ramHistory.map((v, i) => (
                    <div
                      key={i}
                      className={`flex-1 rounded-sm ${v >= 85 ? 'bg-[#E5484D]' : v >= 70 ? 'bg-[#D98A1C]' : 'bg-primary/70'}`}
                      style={{ height: `${Math.max(15, v)}%` }}
                    />
                  ))}
                </div>
              )}
              <p className="text-xs text-muted-foreground">
                Avail: <b>{fmtGb(stats.mem.availableBytes)}</b> · Swap: <b>{fmtGb(stats.mem.swapUsedBytes)}</b> / {fmtGb(stats.mem.swapTotalBytes)} ({swapPct}%)
              </p>
            </div>

            <div className="rounded-3xl bg-card border border-border p-5 space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">CPU, PM2 &amp; Cron</span>
                <Cpu size={16} className="text-primary" />
              </div>
              <div className="text-2xl font-semibold text-foreground">
                {stats.loadAvg[0].toFixed(2)} <span className="text-xs font-normal text-muted-foreground">({stats.cpuCount} cores)</span>
              </div>
              <p className="text-xs text-muted-foreground">
                Load 1/5/15m: <b>{stats.loadAvg.map((v) => v.toFixed(2)).join(' · ')}</b>
              </p>
              <p className="text-xs text-muted-foreground">
                Next.js RSS: <b>{fmtMb(stats.nodeRssBytes)}</b> · 5m Cron:{' '}
                <b className={stats.cronActive ? 'text-[#1F8A5B]' : 'text-[#E5484D]'}>
                  {stats.cronActive === null ? 'N/A' : stats.cronActive ? 'Active' : 'Missing'}
                </b>
              </p>
              {stats.pm2 && stats.pm2[0] && (
                <p className="text-xs text-muted-foreground">
                  PM2 ({stats.pm2[0].name}): <b>{stats.pm2[0].status}</b> · Restarts: <b>{stats.pm2[0].restarts}</b>
                </p>
              )}
            </div>

            <div className="rounded-3xl bg-card border border-border p-5 space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">Storage &amp; Docker</span>
                <HardDrive size={16} className="text-primary" />
              </div>
              <div className="text-2xl font-semibold text-foreground">
                {fmtGb(stats.disk.usedBytes)} <span className="text-xs font-normal text-muted-foreground">/ {fmtGb(stats.disk.totalBytes)} ({diskPct}%)</span>
              </div>
              <div className="h-2 rounded-full bg-muted overflow-hidden">
                <div className="h-full rounded-full bg-primary" style={{ width: `${Math.min(100, diskPct)}%` }} />
              </div>
              <p className="text-xs text-muted-foreground">
                Free storage: <b>{fmtGb(stats.disk.freeBytes)}</b>
              </p>
              {stats.docker && (
                <p className="text-xs text-muted-foreground">
                  Stalwart: <b>{stats.docker.memUsage}</b> ({stats.docker.memPerc}) · CPU <b>{stats.docker.cpuPerc}</b>
                </p>
              )}
            </div>

            <div className="rounded-3xl bg-card border border-border p-5 space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">Mail &amp; Database</span>
                <Mail size={16} className="text-primary" />
              </div>
              <div className="text-2xl font-semibold text-foreground">
                {stats.mail.inbox >= 0 ? stats.mail.inbox.toLocaleString() : '—'} <span className="text-xs font-normal text-muted-foreground">Inbox emails</span>
              </div>
              <p className="text-xs text-muted-foreground">
                Trash: <b>{stats.mail.trash}</b> · Junk: <b>{stats.mail.junk}</b>
              </p>
              <p className="text-xs text-muted-foreground">
                Mongo Feed Docs: <b>{stats.mongo.feedDocs.toLocaleString()}</b>
              </p>
            </div>
          </div>

          <div className="rounded-3xl bg-card border border-border overflow-hidden">
            <div className="px-4 sm:px-6 py-4 border-b border-border flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-foreground">Top Memory Processes</h3>
              <span className="text-xs text-muted-foreground">Last updated {new Date(stats.serverTime).toLocaleTimeString()}</span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-muted/40 text-xs text-muted-foreground">
                  <tr>
                    <th className="text-left py-3 px-4 sm:px-6 font-medium">PID</th>
                    <th className="text-left py-3 px-4 sm:px-6 font-medium">Process</th>
                    <th className="text-right py-3 px-4 sm:px-6 font-medium">RAM (MB)</th>
                    <th className="text-right py-3 px-4 sm:px-6 font-medium">RAM %</th>
                    <th className="text-right py-3 px-4 sm:px-6 font-medium">CPU %</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {stats.processes.map((p) => (
                    <tr key={p.pid} className="hover:bg-muted/20">
                      <td className="py-3 px-4 sm:px-6 font-mono text-xs text-muted-foreground">{p.pid}</td>
                      <td className="py-3 px-4 sm:px-6 font-medium text-foreground">{p.name}</td>
                      <td className="py-3 px-4 sm:px-6 text-right font-mono">{fmtMb(p.rssBytes)}</td>
                      <td className="py-3 px-4 sm:px-6 text-right font-mono">{p.memPct.toFixed(1)}%</td>
                      <td className="py-3 px-4 sm:px-6 text-right font-mono">{p.cpuPct.toFixed(1)}%</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}
    </div>
  )
}
