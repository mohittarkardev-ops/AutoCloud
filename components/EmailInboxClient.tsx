'use client'

import Link from 'next/link'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Archive,
  ArrowLeft,
  CheckSquare,
  ChevronDown,
  Clock,
  Inbox,
  Mail,
  MailOpen,
  Plus,
  RefreshCw,
  Search,
  ShieldAlert,
  SlidersHorizontal,
  Square,
  Star,
  Trash2,
  X,
} from 'lucide-react'
import type {
  BulkEmailAction,
  EmailDetail,
  EmailSummary,
  FolderCounts,
  MailboxConfig,
  MailFolderRole,
  RetentionPolicy,
} from '@/lib/mail/types'

const EMPTY_COUNTS: FolderCounts = {
  inbox: { total: 0, unread: 0 },
  starred: { total: 0, unread: 0 },
  archive: { total: 0, unread: 0 },
  junk: { total: 0, unread: 0 },
  trash: { total: 0, unread: 0 },
}

const FOLDERS: Array<{
  key: MailFolderRole
  label: string
  icon: React.ComponentType<{ size?: number; className?: string }>
}> = [
  { key: 'inbox', label: 'Inbox', icon: Inbox },
  { key: 'starred', label: 'Starred', icon: Star },
  { key: 'archive', label: 'Archive', icon: Archive },
  { key: 'junk', label: 'Junk', icon: ShieldAlert },
  { key: 'trash', label: 'Trash', icon: Trash2 },
]

const FOLDER_LABELS: Record<MailFolderRole, string> = {
  inbox: 'Inbox',
  starred: 'Starred',
  archive: 'Archive',
  junk: 'Junk',
  trash: 'Trash',
}

function buildEmailSrcDoc(sanitizedHtml: string): string {
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<style>
  html, body {
    margin: 0;
    padding: 4px;
    font-family: 'Plus Jakarta Sans', system-ui, -apple-system, sans-serif;
    font-size: 14px;
    line-height: 1.6;
    color: #0E1A13;
    background: #FFFFFF;
    overflow-wrap: anywhere;
  }
  img, video { max-width: 100% !important; height: auto !important; }
  table { max-width: 100% !important; }
  pre, code { white-space: pre-wrap; word-break: break-word; }
  a { color: #14663F; }
</style>
</head>
<body>${sanitizedHtml}</body>
</html>`
}

export default function EmailInboxClient({ isAdmin = true }: { isAdmin?: boolean }) {
  const [configured, setConfigured] = useState<boolean>(true)
  const [mailboxes, setMailboxes] = useState<MailboxConfig[]>([])
  const [selectedMailboxId, setSelectedMailboxId] = useState<string>('all')
  const [folder, setFolder] = useState<MailFolderRole>('inbox')
  const [emails, setEmails] = useState<EmailSummary[]>([])
  const [total, setTotal] = useState<number>(0)
  const [page, setPage] = useState<number>(1)
  const [pageSize, setPageSize] = useState<number>(50)
  const [emptying, setEmptying] = useState<boolean>(false)
  const [counts, setCounts] = useState<FolderCounts>(EMPTY_COUNTS)
  const [loading, setLoading] = useState<boolean>(true)
  const [manualRefreshing, setManualRefreshing] = useState<boolean>(false)
  const [error, setError] = useState<string | null>(null)

  // Search & filters
  const [searchOpen, setSearchOpen] = useState<boolean>(false)
  const [q, setQ] = useState<string>('')
  const [fromFilter, setFromFilter] = useState<string>('')
  const [subjectFilter, setSubjectFilter] = useState<string>('')
  const [dateFrom, setDateFrom] = useState<string>('')
  const [dateTo, setDateTo] = useState<string>('')

  // Selection & detail view
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(new Set())
  const [activeEmail, setActiveEmail] = useState<EmailDetail | null>(null)
  const [loadingDetail, setLoadingDetail] = useState<boolean>(false)
  const [viewMode, setViewMode] = useState<'html' | 'text'>('html')
  const [liveConnected, setLiveConnected] = useState<boolean>(false)

  // Modals
  const [showAddMailbox, setShowAddMailbox] = useState<boolean>(false)
  const [newLabel, setNewLabel] = useState<string>('')
  const [newAddress, setNewAddress] = useState<string>('')
  const [newUser, setNewUser] = useState<string>('')
  const [newPass, setNewPass] = useState<string>('')

  const [showRetention, setShowRetention] = useState<boolean>(false)
  const [retention, setRetention] = useState<RetentionPolicy>({
    enabled: false,
    inboxRetentionDays: 30,
    trashRetentionDays: 7,
  })
  const [retentionMsg, setRetentionMsg] = useState<string | null>(null)

  const reqSeqRef = useRef<number>(0)
  const abortRef = useRef<AbortController | null>(null)
  const detailCacheRef = useRef<Map<string, EmailDetail>>(new Map())

  const itemKey = (e: EmailSummary) => `${e.mailboxId}::${e.id}`
  const hasActiveFilters = Boolean(q || fromFilter || subjectFilter || dateFrom || dateTo)

  const fetchEmails = useCallback(
    async (opts?: { background?: boolean; manual?: boolean }) => {
      const seq = ++reqSeqRef.current
      abortRef.current?.abort()
      const controller = new AbortController()
      abortRef.current = controller

      if (!opts?.background) setLoading(true)
      if (opts?.manual) setManualRefreshing(true)
      setError(null)

      try {
        const params = new URLSearchParams({
          folder,
          mailboxId: selectedMailboxId,
          page: String(page),
          limit: String(pageSize),
        })

        let url = `/api/email?${params.toString()}`
        if (hasActiveFilters) {
          if (q) params.set('q', q)
          if (fromFilter) params.set('from', fromFilter)
          if (subjectFilter) params.set('subject', subjectFilter)
          if (dateFrom) params.set('dateFrom', dateFrom)
          if (dateTo) params.set('dateTo', dateTo)
          url = `/api/email/search?${params.toString()}`
        }

        const res = await fetch(url, { cache: 'no-store', signal: controller.signal })
        const data = await res.json()
        if (seq !== reqSeqRef.current) return
        if (!res.ok || !data.success) {
          throw new Error(data.message || 'Failed to load emails')
        }
        setConfigured(data.configured !== false)
        if (Array.isArray(data.mailboxes)) setMailboxes(data.mailboxes)
        setEmails(data.emails || [])
        setTotal(Number(data.total ?? (data.emails || []).length))
        if (data.counts) setCounts(data.counts)
      } catch (err) {
        if ((err as Error)?.name === 'AbortError') return
        if (seq !== reqSeqRef.current) return
        setError(err instanceof Error ? err.message : 'Failed to load emails')
      } finally {
        if (seq === reqSeqRef.current) {
          setLoading(false)
          setManualRefreshing(false)
        }
      }
    },
    [folder, selectedMailboxId, page, pageSize, hasActiveFilters, q, fromFilter, subjectFilter, dateFrom, dateTo]
  )

  const fetchRef = useRef(fetchEmails)
  useEffect(() => {
    fetchRef.current = fetchEmails
  }, [fetchEmails])

  useEffect(() => {
    const delay = hasActiveFilters ? 300 : 0
    const timer = setTimeout(() => {
      fetchEmails()
    }, delay)
    return () => clearTimeout(timer)
  }, [fetchEmails, hasActiveFilters])

  useEffect(() => {
    let es: EventSource | null = null
    let lastSseFetchAt = 0
    let sseTimer: ReturnType<typeof setTimeout> | null = null

    const scheduleSseRefresh = () => {
      if (typeof document !== 'undefined' && document.hidden) return
      const elapsed = Date.now() - lastSseFetchAt
      if (elapsed >= 4000) {
        lastSseFetchAt = Date.now()
        fetchRef.current({ background: true })
      } else if (!sseTimer) {
        sseTimer = setTimeout(() => {
          sseTimer = null
          lastSseFetchAt = Date.now()
          fetchRef.current({ background: true })
        }, 4000 - elapsed)
      }
    }

    try {
      es = new EventSource('/api/email/events')
      es.onopen = () => setLiveConnected(true)
      es.addEventListener('state', scheduleSseRefresh)
      es.addEventListener('status', (ev) => {
        try {
          const parsed = JSON.parse((ev as MessageEvent).data)
          setLiveConnected(Boolean(parsed.connected))
        } catch {
          setLiveConnected(false)
        }
      })
      es.onerror = () => setLiveConnected(false)
    } catch {
      setLiveConnected(false)
    }

    const poll = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return
      fetchRef.current({ background: true })
    }, 20000)

    return () => {
      es?.close()
      if (sseTimer) clearTimeout(sseTimer)
      clearInterval(poll)
    }
  }, [])

  const openEmail = async (item: EmailSummary) => {
    const k = itemKey(item)
    const cached = detailCacheRef.current.get(k)
    if (cached) {
      setActiveEmail(cached)
      if (!item.isRead) {
        setEmails((prev) =>
          prev.map((e) =>
            e.id === item.id && e.mailboxId === item.mailboxId ? { ...e, isRead: true } : e
          )
        )
      }
      return
    }

    setLoadingDetail(true)
    try {
      const res = await fetch(
        `/api/email/${encodeURIComponent(item.id)}?mailboxId=${encodeURIComponent(item.mailboxId)}`
      )
      const data = await res.json()
      if (res.ok && data.email) {
        detailCacheRef.current.set(k, data.email)
        setActiveEmail(data.email)
        setEmails((prev) =>
          prev.map((e) =>
            e.id === item.id && e.mailboxId === item.mailboxId ? { ...e, isRead: true } : e
          )
        )
      }
    } finally {
      setLoadingDetail(false)
    }
  }

  const runBulkAction = async (
    action: BulkEmailAction,
    targetItems?: Array<{ id: string; mailboxId: string }>
  ) => {
    const items =
      targetItems ||
      emails
        .filter((e) => selectedKeys.has(itemKey(e)))
        .map((e) => ({ id: e.id, mailboxId: e.mailboxId }))

    if (items.length === 0) return

    await fetch('/api/email', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, items }),
    })

    if (
      activeEmail &&
      items.some((i) => i.id === activeEmail.id && i.mailboxId === activeEmail.mailboxId) &&
      (action === 'trash' || action === 'archive' || action === 'destroy')
    ) {
      setActiveEmail(null)
    }

    setSelectedKeys(new Set())
    await fetchEmails()
  }

  const toggleSelect = (item: EmailSummary) => {
    const k = itemKey(item)
    setSelectedKeys((prev) => {
      const next = new Set(prev)
      if (next.has(k)) next.delete(k)
      else next.add(k)
      return next
    })
  }

  const allSelected = useMemo(
    () => emails.length > 0 && emails.every((e) => selectedKeys.has(itemKey(e))),
    [emails, selectedKeys]
  )

  const toggleSelectAll = () => {
    if (allSelected) {
      setSelectedKeys(new Set())
    } else {
      setSelectedKeys(new Set(emails.map(itemKey)))
    }
  }

  const handleEmptyFolder = async () => {
    const isTrash = folder === 'trash'
    const label = FOLDER_LABELS[folder]
    const msg = isTrash
      ? `Permanently delete ALL emails in ${label}? This cannot be undone.`
      : `Move ALL emails in ${label} to Trash?`
    if (!window.confirm(msg)) return

    setEmptying(true)
    try {
      let totalAffected = 0
      for (let round = 0; round < 50; round++) {
        const res = await fetch('/api/email', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'emptyFolder',
            folder,
            mailboxId: selectedMailboxId,
            permanent: isTrash,
          }),
        })
        if (!res.ok) break
        const data = await res.json()
        totalAffected += Number(data.affected || 0)
        if (!data.hasMore) break
      }
      setSelectedKeys(new Set())
      setActiveEmail(null)
      setPage(1)
      await fetchEmails({ manual: true })
    } finally {
      setEmptying(false)
    }
  }

  const resetFilters = () => {
    setQ('')
    setFromFilter('')
    setSubjectFilter('')
    setDateFrom('')
    setDateTo('')
    setPage(1)
  }

  const handleAddMailbox = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!newAddress.trim()) return
    const res = await fetch('/api/email/mailboxes', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        label: newLabel || newAddress,
        address: newAddress,
        stalwartUsername: newUser || newAddress,
        stalwartPassword: newPass || undefined,
      }),
    })
    if (res.ok) {
      setNewLabel('')
      setNewAddress('')
      setNewUser('')
      setNewPass('')
      setShowAddMailbox(false)
      await fetchEmails()
    }
  }

  const openRetentionModal = async () => {
    setShowRetention(true)
    setRetentionMsg(null)
    const res = await fetch('/api/email/retention')
    if (res.ok) {
      const data = await res.json()
      if (data.policy) setRetention(data.policy)
    }
  }

  const saveRetention = async (runNow = false) => {
    if (runNow && !window.confirm('Permanently delete expired emails in Inbox and Trash right now?')) {
      return
    }
    setRetentionMsg(runNow ? 'Starting cleanup...' : null)
    let totalDeleted = 0
    for (let round = 0; round < (runNow ? 50 : 1); round++) {
      const res = await fetch('/api/email/retention', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(runNow ? { action: 'run_now', ...retention } : retention),
      })
      const data = await res.json()
      if (!res.ok || !data.success) {
        setRetentionMsg(data.message || 'Action failed')
        return
      }
      if (data.policy) setRetention(data.policy)
      if (!runNow) {
        setRetentionMsg('Retention policy saved.')
        return
      }
      totalDeleted += Number(data.deletedCount ?? 0)
      if (!data.hasMore) break
      setRetentionMsg(`Cleaning... permanently deleted ${totalDeleted.toLocaleString()} expired email(s) so far...`)
    }
    setRetentionMsg(`Cleanup complete: permanently deleted ${totalDeleted.toLocaleString()} expired email(s).`)
    await fetchEmails({ manual: true })
  }

  const emailSrcDoc = useMemo(
    () => (activeEmail ? buildEmailSrcDoc(activeEmail.sanitizedHtml) : ''),
    [activeEmail]
  )

  return (
    <div className="space-y-4">
      {/* Header */}
      <header className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            {isAdmin && (
              <Link
                href="/"
                className="lg:hidden inline-flex items-center gap-1.5 text-xs font-medium text-primary hover:underline mb-1"
              >
                <ArrowLeft size={14} /> Back to Dashboard
              </Link>
            )}
            <h2 className="text-3xl font-medium tracking-tight text-foreground">
              Email Inbox
            </h2>
            <p className="text-xs text-muted-foreground mt-0.5">
              Self-hosted inbound mailboxes powered by Stalwart JMAP
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <span
              className={`inline-flex items-center gap-1.5 h-9 px-3 rounded-full text-xs font-medium border ${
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
              {liveConnected ? 'Live' : '20s Poll'}
            </span>

            <div className="relative inline-flex items-center">
              <select
                aria-label="Filter by mailbox"
                value={selectedMailboxId}
                onChange={(e) => {
                  setSelectedMailboxId(e.target.value)
                  setPage(1)
                  setSelectedKeys(new Set())
                }}
                className="h-9 rounded-full border border-border bg-card pl-3.5 pr-8 text-xs font-medium text-foreground leading-none focus:outline-none focus:ring-2 focus:ring-primary/30 cursor-pointer [appearance:none] [-webkit-appearance:none]"
              >
                <option value="all">All Mailboxes ({mailboxes.length})</option>
                {mailboxes.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label} ({m.address})
                  </option>
                ))}
              </select>
              <ChevronDown
                size={14}
                className="pointer-events-none absolute right-3 text-muted-foreground"
              />
            </div>

            {isAdmin && (
              <>
                <button
                  type="button"
                  onClick={() => setShowAddMailbox(true)}
                  className="inline-flex items-center gap-1.5 h-9 px-3.5 rounded-full bg-card border border-border text-xs font-medium hover:bg-accent transition"
                >
                  <Plus size={14} /> Add Mailbox
                </button>

                <button
                  type="button"
                  onClick={openRetentionModal}
                  className="inline-flex items-center gap-1.5 h-9 px-3.5 rounded-full bg-card border border-border text-xs font-medium hover:bg-accent transition"
                >
                  <Clock size={14} /> Retention
                </button>
              </>
            )}

            <button
              type="button"
              onClick={() => fetchEmails({ manual: true })}
              disabled={manualRefreshing}
              className="inline-flex items-center gap-1.5 h-9 px-3.5 rounded-full bg-primary text-primary-foreground text-xs font-medium hover:opacity-90 transition disabled:opacity-60"
            >
              <RefreshCw size={14} className={manualRefreshing ? 'animate-spin' : ''} /> Refresh
            </button>
          </div>
        </div>
      </header>

      {!configured && (
        <div className="rounded-2xl bg-[#FDF4E3] border border-[#F6E1B8] px-5 py-3 text-sm text-[#664d03]">
          <strong>Stalwart Server Not Connected Yet:</strong> Set <code>STALWART_URL</code>,{' '}
          <code>STALWART_USER</code>, and <code>STALWART_PASS</code> in{' '}
          <code>web-dashboard/.env.local</code>, then add a mailbox above.
        </div>
      )}

      {error && (
        <div className="rounded-2xl bg-[#FDEDED] border border-[#F6CFCF] px-5 py-3 text-sm text-[#E5484D]">
          {error}
        </div>
      )}

      {/* Folders + Search Toolbar */}
      <div className="rounded-3xl bg-card p-3.5 border border-border space-y-3">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          {/* Folder Pills */}
          <div className="flex items-center gap-1.5 overflow-x-auto pb-1 lg:pb-0">
            {FOLDERS.map(({ key, label, icon: Icon }) => {
              const active = folder === key
              const c = counts[key]
              return (
                <button
                  key={key}
                  type="button"
                  onClick={() => {
                    setEmails([])
                    setFolder(key)
                    setPage(1)
                    setSelectedKeys(new Set())
                    setActiveEmail(null)
                  }}
                  className={`shrink-0 inline-flex items-center gap-2 px-3.5 py-2 rounded-full text-xs font-medium border transition ${
                    active
                      ? 'bg-primary text-primary-foreground border-primary shadow-sm'
                      : 'bg-background text-muted-foreground hover:bg-accent hover:text-foreground border-border'
                  }`}
                >
                  <Icon size={14} />
                  <span>{label}</span>
                  <span
                    className={`px-1.5 py-0.5 rounded-full text-[11px] ${
                      active ? 'bg-white/20 text-white' : 'bg-card text-foreground border border-border'
                    }`}
                  >
                    {c.unread > 0 ? `${c.unread}/${c.total}` : c.total}
                  </span>
                </button>
              )
            })}
          </div>

          {/* Search Controls */}
          <div className="flex flex-wrap items-center gap-2 flex-1 lg:max-w-xl">
            <div className="relative flex-1 min-w-[180px]">
              <Search size={15} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
              <input
                value={q}
                onChange={(e) => setQ(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && fetchEmails({ manual: true })}
                placeholder="Search emails, sender, subject..."
                className="w-full h-9 pl-9 pr-4 rounded-full bg-background border border-border text-sm focus:outline-none focus:ring-2 focus:ring-primary/30"
              />
            </div>
            <button
              type="button"
              onClick={() => setSearchOpen((v) => !v)}
              className={`inline-flex items-center gap-1.5 h-9 px-3.5 rounded-full border text-xs font-medium transition ${
                searchOpen || fromFilter || subjectFilter || dateFrom || dateTo
                  ? 'bg-accent border-primary/40 text-primary'
                  : 'bg-background border-border text-foreground hover:bg-accent'
              }`}
            >
              <SlidersHorizontal size={14} /> Filters
            </button>
            <button
              type="button"
              onClick={() => fetchEmails({ manual: true })}
              className="h-9 px-4 rounded-full bg-primary text-primary-foreground text-xs font-medium hover:opacity-90 transition"
            >
              Search
            </button>
            {hasActiveFilters && (
              <button
                type="button"
                onClick={resetFilters}
                className="h-9 px-3.5 rounded-full border border-border text-xs text-muted-foreground hover:text-foreground"
              >
                Reset
              </button>
            )}
          </div>
        </div>

        {searchOpen && (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 pt-3 border-t border-border">
            <div>
              <label className="block text-xs font-medium text-muted-foreground mb-1">Sender</label>
              <input
                value={fromFilter}
                onChange={(e) => setFromFilter(e.target.value)}
                placeholder="e.g. icicilombard.com"
                className="w-full h-9 px-3.5 rounded-xl bg-background border border-border text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-muted-foreground mb-1">Subject</label>
              <input
                value={subjectFilter}
                onChange={(e) => setSubjectFilter(e.target.value)}
                placeholder="Subject contains..."
                className="w-full h-9 px-3.5 rounded-xl bg-background border border-border text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-muted-foreground mb-1">From Date</label>
              <input
                type="date"
                value={dateFrom}
                onChange={(e) => setDateFrom(e.target.value)}
                className="w-full h-9 px-3.5 rounded-xl bg-background border border-border text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-muted-foreground mb-1">To Date</label>
              <input
                type="date"
                value={dateTo}
                onChange={(e) => setDateTo(e.target.value)}
                className="w-full h-9 px-3.5 rounded-xl bg-background border border-border text-sm"
              />
            </div>
          </div>
        )}
      </div>

      {/* 2-Column Split: Message List (5/12) + Reading Pane (7/12) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        {/* Message List */}
        <div className="lg:col-span-5 rounded-3xl bg-card border border-border overflow-hidden flex flex-col h-[500px] lg:h-[calc(100vh-280px)] lg:min-h-[480px] lg:max-h-[720px]">
          <div className="flex items-center justify-between px-4 py-3 border-b border-border bg-muted/30 shrink-0">
            <button
              type="button"
              onClick={toggleSelectAll}
              className="inline-flex items-center gap-2 text-xs font-medium text-muted-foreground hover:text-foreground"
            >
              {allSelected ? <CheckSquare size={16} className="text-primary" /> : <Square size={16} />}
              {selectedKeys.size > 0 ? `${selectedKeys.size} selected` : `Select all (${emails.length})`}
            </button>

            {selectedKeys.size > 0 ? (
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => runBulkAction('markRead')}
                  aria-label="Mark selected as read"
                  title="Mark read"
                  className="p-1.5 rounded-lg hover:bg-accent text-muted-foreground hover:text-foreground"
                >
                  <MailOpen size={15} />
                </button>
                <button
                  type="button"
                  onClick={() => runBulkAction('archive')}
                  aria-label="Archive selected"
                  title="Archive"
                  className="p-1.5 rounded-lg hover:bg-accent text-muted-foreground hover:text-foreground"
                >
                  <Archive size={15} />
                </button>
                <button
                  type="button"
                  onClick={() => runBulkAction(folder === 'trash' ? 'destroy' : 'trash')}
                  aria-label={folder === 'trash' ? 'Delete selected permanently' : 'Move selected to Trash'}
                  title={folder === 'trash' ? 'Delete permanently' : 'Move to Trash'}
                  className="p-1.5 rounded-lg hover:bg-[#FDEDED] text-[#E5484D]"
                >
                  <Trash2 size={15} />
                </button>
              </div>
            ) : (
              total > 0 && (
                <button
                  type="button"
                  onClick={handleEmptyFolder}
                  disabled={emptying}
                  className="text-[11px] font-medium px-2.5 py-1 rounded-full bg-[#FDEDED] text-[#E5484D] hover:opacity-90 disabled:opacity-50"
                >
                  {emptying ? 'Clearing...' : folder === 'trash' ? 'Empty Trash' : `Clear ${FOLDER_LABELS[folder]}`}
                </button>
              )
            )}
          </div>

          <div className="divide-y divide-border flex-1 overflow-y-auto">
            {loading && emails.length === 0 ? (
              <div className="p-10 text-center text-sm text-muted-foreground">Loading emails...</div>
            ) : emails.length === 0 ? (
              <div className="p-10 text-center space-y-2">
                <Mail size={28} className="mx-auto text-muted-foreground/60" />
                <p className="text-sm font-medium text-foreground">
                  No emails in {FOLDER_LABELS[folder]}
                </p>
                <p className="text-xs text-muted-foreground">
                  {hasActiveFilters
                    ? 'Try adjusting or clearing your search filters.'
                    : `Your ${FOLDER_LABELS[folder]} folder is empty.`}
                </p>
              </div>
            ) : (
              emails.map((item) => {
                const k = itemKey(item)
                const isSelected = selectedKeys.has(k)
                const isActive =
                  activeEmail?.id === item.id && activeEmail?.mailboxId === item.mailboxId
                const sender = item.from[0]
                return (
                  <div
                    key={k}
                    className={`flex items-start gap-3 px-4 py-3.5 cursor-pointer transition ${
                      isActive ? 'bg-accent/70' : 'hover:bg-muted/40'
                    }`}
                  >
                    <button
                      type="button"
                      aria-label={`Select email ${item.subject}`}
                      onClick={(e) => {
                        e.stopPropagation()
                        toggleSelect(item)
                      }}
                      className="mt-1 text-muted-foreground hover:text-primary"
                    >
                      {isSelected ? <CheckSquare size={16} className="text-primary" /> : <Square size={16} />}
                    </button>

                    <div onClick={() => openEmail(item)} className="flex-1 min-w-0">
                      <div className="flex items-center justify-between gap-2">
                        <span
                          className={`text-sm truncate ${
                            !item.isRead ? 'font-bold text-foreground' : 'font-medium text-foreground/85'
                          }`}
                        >
                          {sender?.name || sender?.email || 'Unknown Sender'}
                        </span>
                        <span className="text-[11px] text-muted-foreground shrink-0">
                          {item.receivedAt
                            ? new Date(item.receivedAt).toLocaleDateString(undefined, {
                                month: 'short',
                                day: 'numeric',
                              })
                            : ''}
                        </span>
                      </div>
                      <div
                        className={`text-sm truncate ${
                          !item.isRead ? 'font-semibold text-foreground' : 'text-foreground/80'
                        }`}
                      >
                        {item.subject}
                      </div>
                      <div className="text-xs text-muted-foreground truncate mt-0.5">{item.preview}</div>
                      <div className="flex items-center gap-2 mt-1">
                        <span className="text-[10px] px-2 py-0.5 rounded-full bg-muted text-muted-foreground">
                          {item.mailboxAddress}
                        </span>
                      </div>
                    </div>

                    <button
                      type="button"
                      aria-label={item.isStarred ? 'Unstar email' : 'Star email'}
                      onClick={(e) => {
                        e.stopPropagation()
                        runBulkAction(item.isStarred ? 'unstar' : 'star', [
                          { id: item.id, mailboxId: item.mailboxId },
                        ])
                      }}
                      className="mt-1 text-muted-foreground hover:text-amber-500"
                    >
                      <Star
                        size={15}
                        className={item.isStarred ? 'fill-amber-400 text-amber-400' : ''}
                      />
                    </button>
                  </div>
                )
              })
            )}
          </div>

          {/* Pagination Footer */}
          {total > 0 && (
            <div className="flex items-center justify-between px-4 py-2.5 border-t border-border bg-muted/20 text-xs text-muted-foreground shrink-0">
              <span>
                {(page - 1) * pageSize + 1}–{Math.min(page * pageSize, total)} of {total.toLocaleString()} (Pg {page}/{Math.max(1, Math.ceil(total / pageSize))})
              </span>
              <div className="flex items-center gap-1.5">
                <select
                  aria-label="Emails per page"
                  value={pageSize}
                  onChange={(e) => {
                    setPageSize(Number(e.target.value))
                    setPage(1)
                  }}
                  className="h-7 rounded-full border border-border bg-card px-2 text-[11px] text-foreground"
                >
                  <option value={50}>50 / pg</option>
                  <option value={100}>100 / pg</option>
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
                  disabled={page * pageSize >= total || loading}
                  onClick={() => setPage((p) => p + 1)}
                  className="h-7 px-2.5 rounded-full border border-border bg-card text-foreground disabled:opacity-40 hover:bg-accent"
                >
                  Next
                </button>
                <button
                  type="button"
                  disabled={page * pageSize >= total || loading}
                  onClick={() => setPage(Math.max(1, Math.ceil(total / pageSize)))}
                  className="h-7 px-2 rounded-full border border-border bg-card text-foreground disabled:opacity-40 hover:bg-accent"
                >
                  »
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Reading Pane */}
        <div className="lg:col-span-7 rounded-3xl bg-card border border-border p-5 flex flex-col h-[560px] lg:h-[calc(100vh-280px)] lg:min-h-[480px] lg:max-h-[720px] overflow-hidden">
          {loadingDetail ? (
            <div className="flex-1 flex items-center justify-center text-sm text-muted-foreground">
              Loading message...
            </div>
          ) : !activeEmail ? (
            <div className="flex-1 flex flex-col items-center justify-center text-center text-muted-foreground space-y-2">
              <MailOpen size={32} className="opacity-50" />
              <p className="text-sm font-medium">Select an email to read</p>
            </div>
          ) : (
            <div className="flex flex-col h-full min-h-0 space-y-3">
              <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border pb-3.5 shrink-0">
                <div className="space-y-1 min-w-0 flex-1">
                  <h3 className="text-lg font-semibold text-foreground break-words">
                    {activeEmail.subject}
                  </h3>
                  <p className="text-xs text-muted-foreground">
                    From:{' '}
                    <span className="font-medium text-foreground">
                      {activeEmail.from[0]?.name || activeEmail.from[0]?.email}
                    </span>{' '}
                    {activeEmail.from[0]?.name ? `<${activeEmail.from[0]?.email}>` : ''}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    To: {activeEmail.mailboxAddress} ·{' '}
                    {activeEmail.receivedAt ? new Date(activeEmail.receivedAt).toLocaleString() : ''}
                  </p>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => setViewMode(viewMode === 'html' ? 'text' : 'html')}
                    className="h-8 px-3 rounded-full border border-border text-xs font-medium hover:bg-accent"
                  >
                    {viewMode === 'html' ? 'Plain Text' : 'HTML View'}
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      runBulkAction(folder === 'trash' ? 'destroy' : 'trash', [
                        { id: activeEmail.id, mailboxId: activeEmail.mailboxId },
                      ])
                    }
                    className="h-8 px-3 rounded-full bg-[#FDEDED] text-[#E5484D] text-xs font-medium hover:opacity-90"
                  >
                    {folder === 'trash' ? 'Delete Forever' : 'Trash'}
                  </button>
                </div>
              </div>

              <div className="flex-1 min-h-0 overflow-hidden">
                {viewMode === 'html' ? (
                  <iframe
                    title={activeEmail.subject}
                    srcDoc={emailSrcDoc}
                    sandbox="allow-popups allow-popups-to-escape-sandbox"
                    className="w-full h-full border-0 rounded-2xl bg-white"
                  />
                ) : (
                  <pre className="h-full overflow-y-auto whitespace-pre-wrap text-xs text-foreground font-sans bg-background p-4 rounded-2xl border border-border">
                    {activeEmail.textBody || '(No plain text content)'}
                  </pre>
                )}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Add Mailbox Modal */}
      {showAddMailbox && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="add-mailbox-title"
          className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4"
        >
          <form
            onSubmit={handleAddMailbox}
            className="w-full max-w-md rounded-3xl bg-card p-6 border border-border space-y-4 shadow-xl"
          >
            <div className="flex items-center justify-between">
              <h3 id="add-mailbox-title" className="text-lg font-semibold">
                Add Inbound Mailbox
              </h3>
              <button type="button" aria-label="Close" onClick={() => setShowAddMailbox(false)}>
                <X size={18} />
              </button>
            </div>
            <div className="space-y-3">
              <div>
                <label className="block text-xs font-medium text-muted-foreground mb-1">
                  Display Label
                </label>
                <input
                  required
                  value={newLabel}
                  onChange={(e) => setNewLabel(e.target.value)}
                  placeholder="e.g. ICICI Proposals"
                  className="w-full h-10 px-3.5 rounded-xl bg-background border border-border text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-muted-foreground mb-1">
                  Email Address
                </label>
                <input
                  required
                  type="email"
                  value={newAddress}
                  onChange={(e) => setNewAddress(e.target.value)}
                  placeholder="e.g. proposals@mail.securedriveimf.in"
                  className="w-full h-10 px-3.5 rounded-xl bg-background border border-border text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-muted-foreground mb-1">
                  Stalwart Username
                </label>
                <input
                  value={newUser}
                  onChange={(e) => setNewUser(e.target.value)}
                  placeholder="Defaults to email address"
                  className="w-full h-10 px-3.5 rounded-xl bg-background border border-border text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-muted-foreground mb-1">
                  Stalwart Password
                </label>
                <input
                  type="password"
                  value={newPass}
                  onChange={(e) => setNewPass(e.target.value)}
                  placeholder="Optional if using global env credentials"
                  className="w-full h-10 px-3.5 rounded-xl bg-background border border-border text-sm"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowAddMailbox(false)}
                className="h-9 px-4 rounded-full border border-border text-sm"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="h-9 px-5 rounded-full bg-primary text-primary-foreground text-sm font-medium"
              >
                Save Mailbox
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Retention Policy Modal */}
      {showRetention && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="retention-title"
          className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4"
        >
          <div className="w-full max-w-md rounded-3xl bg-card p-6 border border-border space-y-4 shadow-xl">
            <div className="flex items-center justify-between">
              <h3 id="retention-title" className="text-lg font-semibold">
                Email Retention & Cleanup
              </h3>
              <button type="button" aria-label="Close" onClick={() => setShowRetention(false)}>
                <X size={18} />
              </button>
            </div>
            <div className="space-y-3 text-sm">
              <label className="flex items-center gap-2.5">
                <input
                  type="checkbox"
                  checked={retention.enabled}
                  onChange={(e) => setRetention({ ...retention, enabled: e.target.checked })}
                />
                Enable automatic retention policy
              </label>
              <div>
                <label className="block text-xs text-muted-foreground mb-1">
                  Auto-delete Inbox emails older than (days, 0 = all)
                </label>
                <input
                  type="number"
                  min={0}
                  value={retention.inboxRetentionDays}
                  onChange={(e) =>
                    setRetention({ ...retention, inboxRetentionDays: Number(e.target.value) })
                  }
                  className="w-full h-9 px-3 rounded-xl bg-background border border-border"
                />
              </div>
              <div>
                <label className="block text-xs text-muted-foreground mb-1">
                  Permanently purge Trash older than (days, 0 = purge all)
                </label>
                <input
                  type="number"
                  min={0}
                  value={retention.trashRetentionDays}
                  onChange={(e) =>
                    setRetention({ ...retention, trashRetentionDays: Number(e.target.value) })
                  }
                  className="w-full h-9 px-3 rounded-xl bg-background border border-border"
                />
              </div>
              {retention.lastRunAt && (
                <p className="text-xs text-muted-foreground">
                  Last run: {new Date(retention.lastRunAt).toLocaleString()} (deleted{' '}
                  {retention.lastDeletedCount ?? 0})
                </p>
              )}
              {retentionMsg && <p className="text-xs font-medium text-primary">{retentionMsg}</p>}
            </div>
            <div className="flex justify-between gap-2 pt-2">
              <button
                type="button"
                onClick={() => saveRetention(true)}
                className="h-9 px-4 rounded-full border border-[#F6CFCF] bg-[#FDEDED] text-[#E5484D] text-sm font-medium hover:opacity-90"
              >
                Run Cleanup Now
              </button>
              <button
                type="button"
                onClick={() => saveRetention(false)}
                className="h-9 px-5 rounded-full bg-primary text-primary-foreground text-sm font-medium"
              >
                Save Policy
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
