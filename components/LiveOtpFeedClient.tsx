'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import {
  Check,
  Clock,
  Copy,
  ExternalLink,
  RefreshCw,
  Search,
  Trash2,
  Zap,
} from 'lucide-react'
import type { LiveFeedCounts, LiveFeedRow } from '@/lib/mail/liveFeed'

const EMPTY_COUNTS: LiveFeedCounts = {
  all: 0,
  otp_active: 0,
  link_received: 0,
  otp_used: 0,
  expired: 0,
}

type StatusFilter = 'all' | 'otp_active' | 'link_received' | 'otp_used' | 'expired'

export default function LiveOtpFeedClient() {
  const [rows, setRows] = useState<LiveFeedRow[]>([])
  const [total, setTotal] = useState<number>(0)
  const [counts, setCounts] = useState<LiveFeedCounts>(EMPTY_COUNTS)
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all')
  const [page, setPage] = useState<number>(1)
  const [pageSize, setPageSize] = useState<number>(50)
  const [search, setSearch] = useState<string>('')
  const [loading, setLoading] = useState<boolean>(true)
  const [refreshing, setRefreshing] = useState<boolean>(false)
  const [liveConnected, setLiveConnected] = useState<boolean>(false)
  const [nowMs, setNowMs] = useState<number>(() => Date.now())
  const [copiedKey, setCopiedKey] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const reqSeqRef = useRef<number>(0)
  const abortRef = useRef<AbortController | null>(null)

  const fetchFeed = useCallback(
    async (opts?: { force?: boolean; background?: boolean }) => {
      const seq = ++reqSeqRef.current
      abortRef.current?.abort()
      const controller = new AbortController()
      abortRef.current = controller

      if (!opts?.background) setLoading(true)
      if (opts?.force) setRefreshing(true)
      setError(null)
      try {
        const params = new URLSearchParams({
          status: statusFilter,
          page: String(page),
          limit: String(pageSize),
        })
        if (search.trim()) params.set('q', search.trim())
        if (opts?.force) params.set('force', 'true')

        const res = await fetch(`/api/email/live-feed?${params.toString()}`, {
          cache: 'no-store',
          signal: controller.signal,
        })
        const data = await res.json()
        if (seq !== reqSeqRef.current) return
        if (!res.ok || !data.success) {
          throw new Error(data.message || 'Failed to load live OTP feed')
        }
        setRows(data.rows || [])
        setTotal(Number(data.total ?? 0))
        if (data.counts) setCounts(data.counts)
      } catch (err) {
        if ((err as Error)?.name === 'AbortError') return
        if (seq !== reqSeqRef.current) return
        setError(err instanceof Error ? err.message : 'Failed to load live OTP feed')
      } finally {
        if (seq === reqSeqRef.current) {
          setLoading(false)
          setRefreshing(false)
        }
      }
    },
    [search, statusFilter, page, pageSize]
  )

  const fetchRef = useRef(fetchFeed)
  useEffect(() => {
    fetchRef.current = fetchFeed
  }, [fetchFeed])

  useEffect(() => {
    const timer = setTimeout(() => {
      fetchFeed()
    }, search ? 250 : 0)
    return () => clearTimeout(timer)
  }, [fetchFeed, search])

  // Real-time SSE listener (throttled to prevent email burst storms) + fallback poll
  useEffect(() => {
    let es: EventSource | null = null
    let sseConnected = false
    let lastSseFetchAt = 0
    let sseTimer: ReturnType<typeof setTimeout> | null = null

    const scheduleSseRefresh = () => {
      if (typeof document !== 'undefined' && document.hidden) return
      const elapsed = Date.now() - lastSseFetchAt
      if (elapsed >= 3500) {
        lastSseFetchAt = Date.now()
        fetchRef.current({ background: true })
      } else if (!sseTimer) {
        sseTimer = setTimeout(() => {
          sseTimer = null
          lastSseFetchAt = Date.now()
          fetchRef.current({ background: true })
        }, 3500 - elapsed)
      }
    }

    try {
      es = new EventSource('/api/email/events')
      es.onopen = () => {
        sseConnected = true
        setLiveConnected(true)
      }
      es.addEventListener('state', scheduleSseRefresh)
      es.addEventListener('status', (ev) => {
        try {
          const parsed = JSON.parse((ev as MessageEvent).data)
          sseConnected = Boolean(parsed.connected)
          setLiveConnected(sseConnected)
        } catch {
          sseConnected = false
          setLiveConnected(false)
        }
      })
      es.onerror = () => {
        sseConnected = false
        setLiveConnected(false)
      }
    } catch {
      sseConnected = false
      setLiveConnected(false)
    }

    const poll = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return
      // Skip 12s poll when SSE is healthy; fallback poll at 30s if SSE is down/idle
      if (sseConnected && Date.now() - lastSseFetchAt < 25000) return
      lastSseFetchAt = Date.now()
      fetchRef.current({ background: true })
    }, 10000)

    return () => {
      es?.close()
      if (sseTimer) clearTimeout(sseTimer)
      clearInterval(poll)
    }
  }, [])

  // 1s client countdown tick for 60s OTP expiry
  useEffect(() => {
    const tick = setInterval(() => setNowMs(Date.now()), 1000)
    return () => clearInterval(tick)
  }, [])

  const copyText = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text)
      setCopiedKey(key)
      setTimeout(() => setCopiedKey(null), 1500)
    } catch {
      // ignore clipboard errors
    }
  }

  const removeRow = async (reg: string) => {
    await fetch(`/api/email/live-feed?reg=${encodeURIComponent(reg)}`, {
      method: 'DELETE',
    })
    fetchFeed({ background: true })
  }

  const clearRows = async (mode: 'used' | 'all') => {
    const msg =
      mode === 'all'
        ? 'Clear ALL rows from Live OTP Feed? (Emails remain in Stalwart Inbox)'
        : 'Clear all completed (OTP Used) rows from Live OTP Feed?'
    if (!window.confirm(msg)) return
    await fetch(`/api/email/live-feed?clear=${mode}`, { method: 'DELETE' })
    setPage(1)
    await fetchFeed()
  }

  const totalPages = Math.max(1, Math.ceil(total / pageSize))

  return (
    <div className="space-y-4">
      {/* Header */}
      <header className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-3xl font-medium tracking-tight text-foreground">
            Live OTP Feed
          </h2>
          <p className="text-xs text-muted-foreground mt-0.5">
            High-throughput real-time registration numbers, proposal links, and 60s auto-expiring OTPs
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <span
            className={`inline-flex items-center gap-1.5 h-9 px-3.5 rounded-full text-xs font-medium border ${
              liveConnected
                ? 'bg-[#E8F5EE] text-[#1F8A5B] border-[#CBE8D8]'
                : 'bg-card text-muted-foreground border-border'
            }`}
          >
            <span
              className={`w-2 h-2 rounded-full ${
                liveConnected ? 'bg-[#1F8A5B] animate-pulse' : 'bg-muted-foreground'
              }`}
            />
            {liveConnected ? 'SSE Live' : '5s Auto-Sync'}
          </span>

          <span className="inline-flex items-center gap-1.5 h-9 px-3.5 rounded-full bg-card border border-border text-xs font-semibold text-foreground">
            <Zap size={14} className="text-primary" />
            {counts.otp_active} Active OTP{counts.otp_active === 1 ? '' : 's'}
          </span>

          {counts.otp_used > 0 && (
            <button
              type="button"
              onClick={() => clearRows('used')}
              className="h-9 px-3.5 rounded-full bg-card border border-border text-xs font-medium text-muted-foreground hover:text-foreground hover:bg-accent transition"
            >
              Clear Used ({counts.otp_used})
            </button>
          )}

          <button
            type="button"
            onClick={() => fetchFeed({ force: true })}
            disabled={refreshing}
            className="inline-flex items-center gap-1.5 h-9 px-4 rounded-full bg-primary text-primary-foreground text-xs font-medium hover:opacity-90 transition disabled:opacity-60"
          >
            <RefreshCw size={14} className={refreshing ? 'animate-spin' : ''} /> Sync Now
          </button>
        </div>
      </header>

      {error && (
        <div className="rounded-2xl bg-[#FDEDED] border border-[#F6CFCF] px-5 py-3 text-sm text-[#E5484D]">
          {error}
        </div>
      )}

      {/* Filter Pills + Search Toolbar */}
      <div className="rounded-3xl bg-card p-3.5 border border-border flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="flex items-center gap-1.5 overflow-x-auto pb-1 lg:pb-0">
          {(
            [
              { key: 'all', label: 'All', count: counts.all },
              { key: 'otp_active', label: '● OTP Active', count: counts.otp_active },
              { key: 'link_received', label: 'Link Received', count: counts.link_received },
              { key: 'otp_used', label: '✓ OTP Used', count: counts.otp_used },
              ...(counts.expired > 0 || statusFilter === 'expired'
                ? [{ key: 'expired' as StatusFilter, label: 'Expired', count: counts.expired }]
                : []),
            ] as Array<{ key: StatusFilter; label: string; count: number }>
          ).map((tab) => {
            const active = statusFilter === tab.key
            return (
              <button
                key={tab.key}
                type="button"
                onClick={() => {
                  setStatusFilter(tab.key)
                  setPage(1)
                }}
                className={`shrink-0 inline-flex items-center gap-2 px-3.5 py-2 rounded-full text-xs font-medium border transition ${
                  active
                    ? 'bg-primary text-primary-foreground border-primary shadow-sm'
                    : 'bg-background text-muted-foreground hover:bg-accent hover:text-foreground border-border'
                }`}
              >
                <span>{tab.label}</span>
                <span
                  className={`px-1.5 py-0.5 rounded-full text-[11px] ${
                    active ? 'bg-white/20 text-white' : 'bg-card text-foreground border border-border'
                  }`}
                >
                  {tab.count.toLocaleString()}
                </span>
              </button>
            )
          })}
        </div>

        <div className="flex items-center gap-2 flex-1 lg:max-w-md">
          <div className="relative flex-1">
            <Search size={15} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
            <input
              value={search}
              onChange={(e) => {
                setSearch(e.target.value)
                setPage(1)
              }}
              placeholder="Search Registration No. or Proposal #..."
              className="w-full h-9 pl-9 pr-4 rounded-full bg-background border border-border text-sm focus:outline-none focus:ring-2 focus:ring-primary/30"
            />
          </div>
          {search && (
            <button
              type="button"
              onClick={() => {
                setSearch('')
                setPage(1)
              }}
              className="h-9 px-3.5 rounded-full border border-border text-xs text-muted-foreground hover:text-foreground"
            >
              Clear
            </button>
          )}
        </div>
      </div>

      {/* Live Table */}
      <div className="rounded-3xl bg-card border border-border overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-border bg-muted/30 text-left text-xs font-semibold text-muted-foreground">
                <th className="py-3.5 px-5">Registration No.</th>
                <th className="py-3.5 px-5">Status</th>
                <th className="py-3.5 px-5">Proposal Link</th>
                <th className="py-3.5 px-5">Live OTP (60s)</th>
                <th className="py-3.5 px-5">Updated</th>
                <th className="py-3.5 px-5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {loading && rows.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-12 text-center text-muted-foreground">
                    Syncing live feed...
                  </td>
                </tr>
              ) : rows.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-12 text-center text-muted-foreground">
                    No matching entries. Incoming proposal &amp; OTP emails appear here automatically.
                  </td>
                </tr>
              ) : (
                rows.map((row) => {
                  const expiresAtMs = row.otpExpiresAt ? new Date(row.otpExpiresAt).getTime() : 0
                  const isUsed = row.status === 'otp_used'
                  const remainingSec =
                    !isUsed && row.otp && expiresAtMs > nowMs
                      ? Math.ceil((expiresAtMs - nowMs) / 1000)
                      : 0
                  const activeOtp = !isUsed && remainingSec > 0 ? row.otp : null

                  return (
                    <tr key={row.id} className="hover:bg-muted/30 transition">
                      <td className="py-3 px-5 whitespace-nowrap">
                        <span className="inline-flex items-center px-3 py-1 rounded-full bg-accent text-primary font-mono font-bold text-xs">
                          {row.registrationNo}
                        </span>
                        {row.proposalNo && (
                          <div className="text-[11px] text-muted-foreground mt-1">
                            Proposal #{row.proposalNo}
                          </div>
                        )}
                        {row.recipientAlias && (
                          <div className="text-[10px] text-muted-foreground/80 font-mono mt-0.5 truncate max-w-[200px]" title={row.recipientAlias}>
                            {row.recipientAlias}
                          </div>
                        )}
                      </td>

                      <td className="py-3 px-5 whitespace-nowrap">
                        {row.status === 'otp_used' ? (
                          <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-medium bg-[#E8F5EE] text-[#1F8A5B] border border-[#CBE8D8]">
                            ✓ OTP Used
                          </span>
                        ) : activeOtp ? (
                          <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-medium bg-[#FDF4E3] text-[#D98A1C] border border-[#F6E1B8]">
                            ● OTP Active ({remainingSec}s)
                          </span>
                        ) : row.link ? (
                          <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-medium bg-muted text-foreground border border-border">
                            Link Received
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-medium bg-[#FDEDED] text-[#E5484D] border border-[#F6CFCF]">
                            Expired
                          </span>
                        )}
                      </td>

                      <td className="py-3 px-5 max-w-[340px]">
                        {row.link ? (
                          <div className="flex items-center gap-2">
                            <a
                              href={row.link}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="text-xs text-primary hover:underline truncate inline-flex items-center gap-1 max-w-[260px]"
                              title={row.link}
                            >
                              {row.link}
                              <ExternalLink size={12} className="shrink-0" />
                            </a>
                            <button
                              type="button"
                              onClick={() => copyText(`link-${row.id}`, row.link!)}
                              aria-label={`Copy link for ${row.registrationNo}`}
                              className="p-1.5 rounded-lg hover:bg-accent text-muted-foreground hover:text-foreground shrink-0"
                            >
                              {copiedKey === `link-${row.id}` ? (
                                <Check size={14} className="text-[#1F8A5B]" />
                              ) : (
                                <Copy size={14} />
                              )}
                            </button>
                          </div>
                        ) : (
                          <span className="text-xs text-muted-foreground">—</span>
                        )}
                      </td>

                      <td className="py-3 px-5 whitespace-nowrap">
                        {isUsed ? (
                          <span className="text-xs font-medium text-[#1F8A5B]">Used</span>
                        ) : activeOtp ? (
                          <div className="inline-flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => copyText(`otp-${row.id}`, activeOtp)}
                              className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-[#E8F5EE] border border-[#CBE8D8] text-[#1F8A5B] font-mono font-bold text-sm hover:opacity-90"
                              title="Click to copy OTP"
                            >
                              {activeOtp}
                              {copiedKey === `otp-${row.id}` ? (
                                <Check size={13} />
                              ) : (
                                <Copy size={13} />
                              )}
                            </button>
                            <span
                              className={`inline-flex items-center gap-1 text-xs font-medium px-2 py-0.5 rounded-full ${
                                remainingSec <= 15
                                  ? 'bg-[#FDEDED] text-[#E5484D]'
                                  : 'bg-[#FDF4E3] text-[#D98A1C]'
                              }`}
                            >
                              <Clock size={11} />
                              {remainingSec}s
                            </span>
                          </div>
                        ) : (
                          <span className="text-xs text-muted-foreground">No active OTP</span>
                        )}
                      </td>

                      <td className="py-3 px-5 whitespace-nowrap text-xs text-muted-foreground">
                        {new Date(row.updatedAt).toLocaleTimeString()}
                      </td>

                      <td className="py-3 px-5 text-right whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => removeRow(row.registrationNo)}
                          aria-label={`Remove ${row.registrationNo}`}
                          className="p-1.5 rounded-lg hover:bg-[#FDEDED] text-muted-foreground hover:text-[#E5484D] transition"
                        >
                          <Trash2 size={15} />
                        </button>
                      </td>
                    </tr>
                  )
                })
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination Footer */}
        {total > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-2 px-5 py-3 border-t border-border bg-muted/20 text-xs text-muted-foreground">
            <span>
              {(page - 1) * pageSize + 1}–{Math.min(page * pageSize, total)} of {total.toLocaleString()} (Pg {page}/{totalPages})
            </span>
            <div className="flex items-center gap-1.5">
              <select
                aria-label="Rows per page"
                value={pageSize}
                onChange={(e) => {
                  setPageSize(Number(e.target.value))
                  setPage(1)
                }}
                className="h-7 rounded-full border border-border bg-card px-2 text-[11px] text-foreground"
              >
                <option value={50}>50 / pg</option>
                <option value={100}>100 / pg</option>
                <option value={200}>200 / pg</option>
              </select>
              <button
                type="button"
                disabled={page <= 1 || loading}
                onClick={() => setPage(1)}
                className="h-7 px-2 rounded-full border border-border bg-card text-foreground disabled:opacity-40 hover:bg-accent"
              >
                «
              </button>
              <button
                type="button"
                disabled={page <= 1 || loading}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="h-7 px-2.5 rounded-full border border-border bg-card text-foreground disabled:opacity-40 hover:bg-accent"
              >
                Prev
              </button>
              <button
                type="button"
                disabled={page >= totalPages || loading}
                onClick={() => setPage((p) => p + 1)}
                className="h-7 px-2.5 rounded-full border border-border bg-card text-foreground disabled:opacity-40 hover:bg-accent"
              >
                Next
              </button>
              <button
                type="button"
                disabled={page >= totalPages || loading}
                onClick={() => setPage(totalPages)}
                className="h-7 px-2 rounded-full border border-border bg-card text-foreground disabled:opacity-40 hover:bg-accent"
              >
                »
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
