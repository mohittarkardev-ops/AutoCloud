'use client'

import { useCallback, useEffect, useState } from 'react'
import { Activity, Cpu, Database, HardDrive, Mail, RefreshCw, Server, Trash2 } from 'lucide-react'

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
  mongo: {
    feedDocs: number
    onlineDevices: number
    totalDevices: number
  }
  mail: {
    inbox: number
    trash: number
    junk: number
  }
}

const fmtGb = (b: number) => `${(b / 1024 ** 3).toFixed(2)} GB`
const fmtMb = (b: number) => `${(b / 1024 ** 2).toFixed(0)} MB`
const fmtUptime = (sec: number) => {
  const d = Math.floor(sec / 86400)
  const h = Math.floor((sec % 86400) / 3600)
  const m = Math.floor((sec % 3600) / 60)
  return d > 0 ? `${d}d ${h}h ${m}m` : `${h}h ${m}m`
}

export function VpsMonitorClient() {
  const [stats, setStats] = useState<VpsStats | null>(null)
  const [loading, setLoading] = useState(true)
  const [livePoll, setLivePoll] = useState(true)
  const [cleaning, setCleaning] = useState(false)
  const [actionMsg, setActionMsg] = useState<string | null>(null)

  const fetchStats = useCallback(async () => {
    try {
      const res = await fetch('/api/vps/stats', { cache: 'no-store' })
      if (res.ok) {
        const data = await res.json()
        if (data.success) setStats(data)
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

  const runCleanup = async () => {
    setCleaning(true)
    setActionMsg('Cleaning >2h old emails & pruning feed...')
    try {
      let totalDeleted = 0
      for (let i = 0; i < 15; i++) {
        const res = await fetch('/api/vps/stats', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'cleanup_mail', maxAgeHours: 2 }),
        })
        const data = await res.json()
        if (!res.ok || !data.success) {
          setActionMsg(data.message || 'Cleanup failed')
          return
        }
        totalDeleted += Number(data.oldDeleted || 0) + Number(data.purgedEmails || 0)
        if (!data.hasMore) break
      }
      setActionMsg(`Cleanup done: purged ${totalDeleted.toLocaleString()} emails (>2h & used OTPs).`)
      await fetchStats()
    } finally {
      setCleaning(false)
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

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-3xl font-medium tracking-tight text-foreground flex items-center gap-2.5">
            <Server className="text-primary" size={26} />
            VPS Health Monitor
          </h2>
          <p className="text-xs text-muted-foreground mt-1">
            {stats ? `${stats.hostname} · ${stats.platform} · Uptime ${fmtUptime(stats.uptimeSec)}` : 'Loading host telemetry...'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setLivePoll((v) => !v)}
            className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-full text-xs font-medium border transition ${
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
            disabled={cleaning}
            onClick={runCleanup}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-full text-xs font-medium border border-[#F6CFCF] bg-[#FDEDED] text-[#E5484D] hover:opacity-90 disabled:opacity-50"
          >
            <Trash2 size={13} />
            {cleaning ? 'Cleaning...' : 'Purge >2h Mail'}
          </button>

          <button
            type="button"
            onClick={fetchStats}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-full bg-primary text-primary-foreground text-xs font-medium hover:opacity-90"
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
          Reading VPS metrics...
        </div>
      ) : stats && (
        <>
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4">
            {/* RAM Card */}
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
              <p className="text-xs text-muted-foreground">
                Available: <b>{fmtGb(stats.mem.availableBytes)}</b> · Swap: <b>{fmtGb(stats.mem.swapUsedBytes)}</b> / {fmtGb(stats.mem.swapTotalBytes)} ({swapPct}%)
              </p>
            </div>

            {/* CPU Card */}
            <div className="rounded-3xl bg-card border border-border p-5 space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">CPU &amp; Load</span>
                <Cpu size={16} className="text-primary" />
              </div>
              <div className="text-2xl font-semibold text-foreground">
                {stats.loadAvg[0].toFixed(2)} <span className="text-xs font-normal text-muted-foreground">({stats.cpuCount} cores)</span>
              </div>
              <p className="text-xs text-muted-foreground">
                Load 1m / 5m / 15m: <b>{stats.loadAvg.map((v) => v.toFixed(2)).join(' · ')}</b>
              </p>
              <p className="text-xs text-muted-foreground">
                Next.js RSS: <b>{fmtMb(stats.nodeRssBytes)}</b>
              </p>
            </div>

            {/* Disk Card */}
            <div className="rounded-3xl bg-card border border-border p-5 space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">Disk Usage</span>
                <HardDrive size={16} className="text-primary" />
              </div>
              <div className="text-2xl font-semibold text-foreground">
                {fmtGb(stats.disk.usedBytes)} <span className="text-xs font-normal text-muted-foreground">/ {fmtGb(stats.disk.totalBytes)} ({diskPct}%)</span>
              </div>
              <div className="h-2 rounded-full bg-muted overflow-hidden">
                <div className="h-full rounded-full bg-primary" style={{ width: `${Math.min(100, diskPct)}%` }} />
              </div>
              <p className="text-xs text-muted-foreground">
                Free space: <b>{fmtGb(stats.disk.freeBytes)}</b>
              </p>
            </div>

            {/* Mail & Queue Card */}
            <div className="rounded-3xl bg-card border border-border p-5 space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">Mail &amp; Workers</span>
                <Mail size={16} className="text-primary" />
              </div>
              <div className="text-2xl font-semibold text-foreground">
                {stats.mail.inbox >= 0 ? stats.mail.inbox.toLocaleString() : '—'} <span className="text-xs font-normal text-muted-foreground">Inbox emails</span>
              </div>
              <p className="text-xs text-muted-foreground">
                Trash: <b>{stats.mail.trash}</b> · Junk: <b>{stats.mail.junk}</b>
              </p>
              <p className="text-xs text-muted-foreground flex items-center gap-1.5">
                <Database size={12} /> Feed docs: <b>{stats.mongo.feedDocs.toLocaleString()}</b> · Workers online: <b>{stats.mongo.onlineDevices}/{stats.mongo.totalDevices}</b>
              </p>
            </div>
          </div>

          {/* Top Processes Table */}
          <div className="rounded-3xl bg-card border border-border overflow-hidden">
            <div className="px-6 py-4 border-b border-border flex items-center justify-between">
              <h3 className="text-sm font-semibold text-foreground">Top Memory Processes</h3>
              <span className="text-xs text-muted-foreground">Last updated {new Date(stats.serverTime).toLocaleTimeString()}</span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-muted/40 text-xs text-muted-foreground">
                  <tr>
                    <th className="text-left py-3 px-6 font-medium">PID</th>
                    <th className="text-left py-3 px-6 font-medium">Process</th>
                    <th className="text-right py-3 px-6 font-medium">RAM (MB)</th>
                    <th className="text-right py-3 px-6 font-medium">RAM %</th>
                    <th className="text-right py-3 px-6 font-medium">CPU %</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {stats.processes.map((p) => (
                    <tr key={p.pid} className="hover:bg-muted/20">
                      <td className="py-3 px-6 font-mono text-xs text-muted-foreground">{p.pid}</td>
                      <td className="py-3 px-6 font-medium text-foreground">{p.name}</td>
                      <td className="py-3 px-6 text-right font-mono">{fmtMb(p.rssBytes)}</td>
                      <td className="py-3 px-6 text-right font-mono">{p.memPct.toFixed(1)}%</td>
                      <td className="py-3 px-6 text-right font-mono">{p.cpuPct.toFixed(1)}%</td>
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
