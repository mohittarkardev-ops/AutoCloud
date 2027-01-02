import { plainTextToHtml, sanitizeEmailHtml } from './messages'
import type {
  BulkEmailAction,
  EmailDetail,
  EmailParticipant,
  EmailSummary,
  FolderCounts,
  MailboxConfig,
  MailFolderRole,
  SearchFilters,
} from './types'

const JMAP_CORE = 'urn:ietf:params:jmap:core'
const JMAP_MAIL = 'urn:ietf:params:jmap:mail'

interface JmapSession {
  apiUrl: string
  eventSourceUrl?: string
  primaryAccounts: Record<string, string>
  fetchedAt: number
}

interface JmapMailbox {
  id: string
  name: string
  role: string | null
  totalEmails: number
  unreadEmails: number
}

export interface RecentHeaderItem {
  id: string
  mailboxId: string
  subject: string
  to: EmailParticipant[]
  receivedAt: string
  preview: string
}

export interface RecentHeadersResult {
  mailboxId: string
  items: RecentHeaderItem[]
  oldestReceivedAtMs: number | null
  completeWindow: boolean
  failed: boolean
}

const sessionCache = new Map<string, JmapSession>()
const mailboxCache = new Map<string, { list: JmapMailbox[]; fetchedAt: number }>()
const recentHeadersCache = new Map<string, RecentHeadersResult & { expiresAt: number }>()
const recentHeadersInFlight = new Map<string, Promise<RecentHeadersResult>>()
const emailBodyCache = new Map<string, { data: { id: string; mailboxId: string; subject: string; receivedAt: string; textBody: string; htmlBody: string } | null; expiresAt: number }>()
const emailBodyInFlight = new Map<string, Promise<{ id: string; mailboxId: string; subject: string; receivedAt: string; textBody: string; htmlBody: string } | null>>()
const SESSION_TTL_MS = 5 * 60 * 1000
const MAILBOX_TTL_MS = 60 * 1000
const RECENT_HEADERS_TTL_MS = 1500
const RECENT_HEADERS_ERROR_TTL_MS = 2500
const EMAIL_BODY_TTL_MS = 120 * 1000
const EMAIL_BODY_MAX_CACHE = 250

function rewriteOrigin(targetUrl: string | undefined, baseUrl: string): string | undefined {
  if (!targetUrl) return targetUrl
  try {
    const t = new URL(targetUrl, baseUrl)
    const b = new URL(baseUrl)
    t.protocol = b.protocol
    t.host = b.host
    return t.toString()
  } catch {
    return targetUrl
  }
}

export function getStalwartBaseUrl(): string {
  return (process.env.STALWART_URL || '').trim().replace(/\/+$/, '')
}

export function isStalwartConfigured(): boolean {
  return Boolean(getStalwartBaseUrl())
}

function buildAuthHeader(mailbox?: MailboxConfig | null): string {
  const token = (process.env.STALWART_TOKEN || '').trim()
  if (token && !mailbox?.stalwartPassword) {
    return `Bearer ${token}`
  }
  const user = (mailbox?.stalwartUsername || process.env.STALWART_USER || '').trim()
  const pass = (mailbox?.stalwartPassword || process.env.STALWART_PASS || '').trim()
  if (!user || !pass) {
    throw new Error(
      'Stalwart credentials not configured. Set STALWART_USER / STALWART_PASS (or per-mailbox credentials).'
    )
  }
  return `Basic ${Buffer.from(`${user}:${pass}`).toString('base64')}`
}

async function fetchWithRetry(
  url: string,
  init: RequestInit,
  retries = 2,
  timeoutMs = 10_000
): Promise<Response> {
  for (let attempt = 0; attempt <= retries; attempt++) {
    const signal = init.signal || AbortSignal.timeout(timeoutMs)
    const res = await fetch(url, { ...init, signal })
    if (res.status !== 429 && res.status !== 503) {
      return res
    }
    if (attempt === retries) return res
    await res.body?.cancel().catch(() => {})
    const retryAfterSec = Number(res.headers.get('retry-after') || 0)
    const delayMs = retryAfterSec > 0 ? Math.min(2000, retryAfterSec * 1000) : 350 * (attempt + 1)
    await new Promise((r) => setTimeout(r, delayMs))
  }
  return fetch(url, { ...init, signal: init.signal || AbortSignal.timeout(timeoutMs) })
}

async function fetchJmapSession(mailbox?: MailboxConfig | null): Promise<JmapSession> {
  const baseUrl = getStalwartBaseUrl()
  if (!baseUrl) {
    throw new Error('STALWART_URL is not configured in environment variables.')
  }

  const cacheKey = mailbox?.id || '__default__'
  const cached = sessionCache.get(cacheKey)
  if (cached && Date.now() - cached.fetchedAt < SESSION_TTL_MS) {
    return cached
  }

  const authHeader = buildAuthHeader(mailbox)
  let res = await fetchWithRetry(`${baseUrl}/.well-known/jmap`, {
    method: 'GET',
    headers: {
      Authorization: authHeader,
      Accept: 'application/json',
    },
    redirect: 'manual',
    cache: 'no-store',
  })

  // Stalwart returns 307 -> /jmap/session; follow manually so Authorization is preserved
  if (res.status >= 300 && res.status < 400) {
    await res.body?.cancel().catch(() => {})
    const location = res.headers.get('location')
    if (location) {
      const targetUrl = location.startsWith('http') ? location : `${baseUrl}${location}`
      res = await fetchWithRetry(targetUrl, {
        method: 'GET',
        headers: {
          Authorization: authHeader,
          Accept: 'application/json',
        },
        cache: 'no-store',
      })
    }
  }

  if (!res.ok) {
    await res.body?.cancel().catch(() => {})
    throw new Error(`Stalwart JMAP session failed (${res.status} ${res.statusText})`)
  }

  const data = await res.json()
  const session: JmapSession = {
    apiUrl: rewriteOrigin(data.apiUrl, baseUrl) || `${baseUrl}/jmap`,
    eventSourceUrl: rewriteOrigin(data.eventSourceUrl, baseUrl),
    primaryAccounts: data.primaryAccounts || {},
    fetchedAt: Date.now(),
  }
  sessionCache.set(cacheKey, session)
  return session
}

async function callJmap(
  mailbox: MailboxConfig | null | undefined,
  methodCalls: unknown[][],
  opts?: { retries?: number; timeoutMs?: number }
): Promise<{ session: JmapSession; accountId: string; methodResponses: [string, Record<string, unknown>, string][] }> {
  const session = await fetchJmapSession(mailbox)
  const accountId = session.primaryAccounts[JMAP_MAIL] || session.primaryAccounts[JMAP_CORE]
  if (!accountId) {
    throw new Error('Stalwart JMAP session did not return a mail accountId.')
  }

  const res = await fetchWithRetry(
    session.apiUrl,
    {
      method: 'POST',
      headers: {
        Authorization: buildAuthHeader(mailbox),
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        using: [JMAP_CORE, JMAP_MAIL],
        methodCalls: methodCalls.map((call) => {
          const [name, args, id] = call as [string, Record<string, unknown>, string]
          return [name, { accountId, ...args }, id]
        }),
      }),
      cache: 'no-store',
    },
    opts?.retries ?? 2,
    opts?.timeoutMs ?? 10_000
  )

  if (!res.ok) {
    await res.body?.cancel().catch(() => {})
    throw new Error(`Stalwart JMAP request failed (${res.status} ${res.statusText})`)
  }

  const payload = await res.json()
  return {
    session,
    accountId,
    methodResponses: payload.methodResponses || [],
  }
}

async function getJmapMailboxes(mailbox?: MailboxConfig | null, forceRefresh = false): Promise<JmapMailbox[]> {
  const cacheKey = mailbox?.id || '__default__'
  const cached = mailboxCache.get(cacheKey)
  if (!forceRefresh && cached && Date.now() - cached.fetchedAt < MAILBOX_TTL_MS) {
    return cached.list
  }

  const { methodResponses } = await callJmap(mailbox, [
    ['Mailbox/get', { properties: ['id', 'name', 'role', 'totalEmails', 'unreadEmails'] }, 'mb'],
  ])
  const resp = methodResponses.find((r) => r[2] === 'mb')
  const list = (resp?.[1]?.list as JmapMailbox[] | undefined) || []
  mailboxCache.set(cacheKey, { list, fetchedAt: Date.now() })
  return list
}

function findMailboxByRole(mailboxes: JmapMailbox[], role: 'inbox' | 'archive' | 'junk' | 'trash'): JmapMailbox | undefined {
  const byRole = mailboxes.find((m) => (m.role || '').toLowerCase() === role)
  if (byRole) return byRole
  return mailboxes.find((m) => m.name.toLowerCase() === role)
}

function resolveFolderFromIds(
  mailboxIds: Record<string, boolean> | undefined,
  jmapMailboxes: JmapMailbox[],
  isStarred: boolean
): MailFolderRole {
  if (mailboxIds) {
    const trash = findMailboxByRole(jmapMailboxes, 'trash')
    if (trash && mailboxIds[trash.id]) return 'trash'
    const junk = findMailboxByRole(jmapMailboxes, 'junk')
    if (junk && mailboxIds[junk.id]) return 'junk'
    const archive = findMailboxByRole(jmapMailboxes, 'archive')
    if (archive && mailboxIds[archive.id]) return 'archive'
  }
  if (isStarred) return 'starred'
  return 'inbox'
}

function mapParticipants(raw: unknown): EmailParticipant[] {
  if (!Array.isArray(raw)) return []
  return raw.map((p) => ({
    name: String((p as Record<string, unknown>)?.name || ''),
    email: String((p as Record<string, unknown>)?.email || ''),
  }))
}

function buildCountsFromResponses(
  jmapMailboxes: JmapMailbox[],
  starredTotal: number,
  starredUnread: number
): FolderCounts {
  const inbox = findMailboxByRole(jmapMailboxes, 'inbox')
  const archive = findMailboxByRole(jmapMailboxes, 'archive')
  const junk = findMailboxByRole(jmapMailboxes, 'junk')
  const trash = findMailboxByRole(jmapMailboxes, 'trash')
  return {
    inbox: { total: inbox?.totalEmails || 0, unread: inbox?.unreadEmails || 0 },
    starred: { total: starredTotal, unread: starredUnread },
    archive: { total: archive?.totalEmails || 0, unread: archive?.unreadEmails || 0 },
    junk: { total: junk?.totalEmails || 0, unread: junk?.unreadEmails || 0 },
    trash: { total: trash?.totalEmails || 0, unread: trash?.unreadEmails || 0 },
  }
}

export async function queryEmails(
  mailbox: MailboxConfig,
  filters: SearchFilters & { includeCounts?: boolean; allNonTrash?: boolean }
): Promise<{ emails: EmailSummary[]; total: number; counts: FolderCounts }> {
  // Use cached mailbox IDs so we don't pay an extra roundtrip before querying;
  // Mailbox/get is ALSO included inside the single batch call below when includeCounts is true.
  let jmapMailboxes = await getJmapMailboxes(mailbox)
  const folder = filters.folder || 'inbox'
  const jmapFilter: Record<string, unknown> = {}

  if (filters.allNonTrash) {
    const inboxBox = findMailboxByRole(jmapMailboxes, 'inbox')
    const junkBox = findMailboxByRole(jmapMailboxes, 'junk')
    const ids = [inboxBox?.id, junkBox?.id].filter(Boolean) as string[]
    if (ids.length === 1) jmapFilter.inMailbox = ids[0]
    else if (ids.length > 1) jmapFilter.inMailboxOtherThan = [findMailboxByRole(jmapMailboxes, 'trash')?.id].filter(Boolean)
  } else if (folder === 'starred') {
    jmapFilter.hasKeyword = '$flagged'
  } else {
    const targetBox = findMailboxByRole(jmapMailboxes, folder)
    if (targetBox) {
      jmapFilter.inMailbox = targetBox.id
    }
  }

  if (filters.q) jmapFilter.text = filters.q.trim()
  if (filters.from) jmapFilter.from = filters.from.trim()
  if (filters.subject) jmapFilter.subject = filters.subject.trim()
  if (filters.dateFrom) {
    jmapFilter.after = new Date(`${filters.dateFrom}T00:00:00.000Z`).toISOString()
  }
  if (filters.dateTo) {
    jmapFilter.before = new Date(`${filters.dateTo}T23:59:59.999Z`).toISOString()
  }

  const limit = Math.min(100, Math.max(1, filters.limit ?? 30))
  const position = Math.max(0, filters.offset ?? 0)
  const includeCounts = filters.includeCounts !== false

  const batchCalls: unknown[][] = [
    [
      'Email/query',
      {
        filter: jmapFilter,
        sort: [{ property: 'receivedAt', isAscending: false }],
        position,
        limit,
        calculateTotal: true,
      },
      'q1',
    ],
    [
      'Email/get',
      {
        '#ids': { resultOf: 'q1', name: 'Email/query', path: '/ids' },
        properties: [
          'id',
          'threadId',
          'subject',
          'from',
          'to',
          'receivedAt',
          'preview',
          'keywords',
          'mailboxIds',
        ],
      },
      'g1',
    ],
  ]

  if (includeCounts) {
    batchCalls.push(
      ['Mailbox/get', { properties: ['id', 'name', 'role', 'totalEmails', 'unreadEmails'] }, 'mb'],
      ['Email/query', { filter: { hasKeyword: '$flagged' }, limit: 0, calculateTotal: true }, 'starredTotal'],
      ['Email/query', { filter: { hasKeyword: '$flagged', notKeyword: '$seen' }, limit: 0, calculateTotal: true }, 'starredUnread']
    )
  }

  // Single HTTP roundtrip to Stalwart!
  const { methodResponses } = await callJmap(mailbox, batchCalls)

  const queryResp = methodResponses.find((r) => r[2] === 'q1')?.[1] || {}
  const getResp = methodResponses.find((r) => r[2] === 'g1')?.[1] || {}
  const rawList = (getResp.list as Record<string, unknown>[] | undefined) || []

  if (includeCounts) {
    const freshBoxes = methodResponses.find((r) => r[2] === 'mb')?.[1]?.list as JmapMailbox[] | undefined
    if (freshBoxes) {
      jmapMailboxes = freshBoxes
      mailboxCache.set(mailbox.id || '__default__', { list: freshBoxes, fetchedAt: Date.now() })
    }
  }

  const emails: EmailSummary[] = rawList.map((item) => {
    const keywords = (item.keywords as Record<string, boolean> | undefined) || {}
    const isRead = Boolean(keywords['$seen'])
    const isStarred = Boolean(keywords['$flagged'])
    const mbIds = (item.mailboxIds as Record<string, boolean> | undefined) || {}
    return {
      id: String(item.id),
      mailboxId: mailbox.id,
      mailboxAddress: mailbox.address,
      threadId: item.threadId ? String(item.threadId) : undefined,
      subject: String(item.subject || '(No Subject)'),
      from: mapParticipants(item.from),
      to: mapParticipants(item.to),
      receivedAt: String(item.receivedAt || ''),
      preview: String(item.preview || ''),
      isRead,
      isStarred,
      folder: resolveFolderFromIds(mbIds, jmapMailboxes, isStarred),
    }
  })

  const starredTotal = Number(methodResponses.find((r) => r[2] === 'starredTotal')?.[1]?.total || 0)
  const starredUnread = Number(methodResponses.find((r) => r[2] === 'starredUnread')?.[1]?.total || 0)
  const counts = buildCountsFromResponses(jmapMailboxes, starredTotal, starredUnread)

  return {
    emails,
    total: Number(queryResp.total ?? emails.length),
    counts,
  }
}

export async function getRecentMailboxHeadersDetailed(
  mailbox: MailboxConfig,
  limit = 300
): Promise<RecentHeadersResult> {
  const key = mailbox.id
  const cached = recentHeadersCache.get(key)
  if (cached && Date.now() < cached.expiresAt) {
    return cached
  }
  const existing = recentHeadersInFlight.get(key)
  if (existing) return existing

  const p = (async (): Promise<RecentHeadersResult> => {
    try {
      const jmapMailboxes = await getJmapMailboxes(mailbox)
      const inboxBox = findMailboxByRole(jmapMailboxes, 'inbox')
      const filter: Record<string, unknown> = inboxBox ? { inMailbox: inboxBox.id } : {}

      // Skip querying empty secondary mailboxes every 1.5s when totalEmails is 0
      if (inboxBox && inboxBox.totalEmails === 0 && mailbox.address !== process.env.STALWART_USER) {
        const emptyRes: RecentHeadersResult = {
          mailboxId: mailbox.id,
          items: [],
          oldestReceivedAtMs: 0,
          completeWindow: true,
          failed: false,
        }
        recentHeadersCache.set(key, { ...emptyRes, expiresAt: Date.now() + MAILBOX_TTL_MS })
        return emptyRes
      }

      const { methodResponses } = await callJmap(
        mailbox,
        [
          [
            'Email/query',
            {
              filter,
              sort: [{ property: 'receivedAt', isAscending: false }],
              position: 0,
              limit,
              calculateTotal: false,
            },
            'q1',
          ],
          [
            'Email/get',
            {
              '#ids': { resultOf: 'q1', name: 'Email/query', path: '/ids' },
              properties: ['id', 'subject', 'to', 'receivedAt', 'preview'],
            },
            'g1',
          ],
        ],
        { retries: 1, timeoutMs: 8_000 }
      )

      const list = (methodResponses.find((r) => r[2] === 'g1')?.[1]?.list as Record<string, unknown>[] | undefined) || []
      const items: RecentHeaderItem[] = list.map((item) => ({
        id: String(item.id),
        mailboxId: mailbox.id,
        subject: String(item.subject || ''),
        to: mapParticipants(item.to),
        receivedAt: String(item.receivedAt || ''),
        preview: String(item.preview || ''),
      }))

      let oldestMs: number | null = null
      for (const it of items) {
        const t = new Date(it.receivedAt).getTime()
        if (!Number.isNaN(t) && (oldestMs === null || t < oldestMs)) {
          oldestMs = t
        }
      }

      const result: RecentHeadersResult = {
        mailboxId: mailbox.id,
        items,
        oldestReceivedAtMs: oldestMs,
        completeWindow: items.length < limit,
        failed: false,
      }
      recentHeadersCache.set(key, { ...result, expiresAt: Date.now() + RECENT_HEADERS_TTL_MS })
      return result
    } catch {
      const failRes: RecentHeadersResult = {
        mailboxId: mailbox.id,
        items: cached?.items || [],
        oldestReceivedAtMs: cached?.oldestReceivedAtMs ?? null,
        completeWindow: false,
        failed: true,
      }
      recentHeadersCache.set(key, { ...failRes, expiresAt: Date.now() + RECENT_HEADERS_ERROR_TTL_MS })
      return failRes
    } finally {
      recentHeadersInFlight.delete(key)
    }
  })()

  recentHeadersInFlight.set(key, p)
  return p
}

export async function getRecentMailboxHeaders(
  mailbox: MailboxConfig,
  limit = 300
): Promise<RecentHeaderItem[]> {
  const res = await getRecentMailboxHeadersDetailed(mailbox, limit)
  return res.items
}

export async function getMailboxFolderCounts(mailbox: MailboxConfig): Promise<FolderCounts> {
  const { methodResponses } = await callJmap(mailbox, [
    ['Mailbox/get', { properties: ['id', 'name', 'role', 'totalEmails', 'unreadEmails'] }, 'mb'],
  ])
  const mbList = (methodResponses.find((r) => r[2] === 'mb')?.[1]?.list as JmapMailbox[] | undefined) || []
  const byRole = (role: 'inbox' | 'archive' | 'junk' | 'trash'): { total: number; unread: number } => {
    const b = findMailboxByRole(mbList, role)
    return { total: b?.totalEmails ?? 0, unread: b?.unreadEmails ?? 0 }
  }
  return {
    inbox: byRole('inbox'),
    starred: { total: 0, unread: 0 },
    archive: byRole('archive'),
    junk: byRole('junk'),
    trash: byRole('trash'),
  }
}

export async function getEmailsBatch(
  mailbox: MailboxConfig,
  ids: string[]
): Promise<Array<{ id: string; subject: string; to: EmailParticipant[]; receivedAt: string; textBody: string; htmlBody: string }>> {
  if (!ids.length) return []
  const out: Array<{ id: string; subject: string; to: EmailParticipant[]; receivedAt: string; textBody: string; htmlBody: string }> = []

  for (let i = 0; i < ids.length; i += 100) {
    const chunk = ids.slice(i, i + 100)
    const { methodResponses } = await callJmap(mailbox, [
      [
        'Email/get',
        {
          ids: chunk,
          properties: ['id', 'subject', 'to', 'receivedAt', 'textBody', 'htmlBody', 'bodyValues'],
          fetchTextBodyValues: true,
          fetchHTMLBodyValues: true,
        },
        'g1',
      ],
    ])
    const list = (methodResponses.find((r) => r[2] === 'g1')?.[1]?.list as Record<string, unknown>[] | undefined) || []
    for (const item of list) {
      const bodyValues = (item.bodyValues as Record<string, { value?: string }> | undefined) || {}
      const textParts = (item.textBody as Array<{ partId?: string }> | undefined) || []
      const htmlParts = (item.htmlBody as Array<{ partId?: string }> | undefined) || []
      const textBody = textParts.map((p) => (p.partId ? bodyValues[p.partId]?.value || '' : '')).join('\n').trim()
      const htmlBody = htmlParts.map((p) => (p.partId ? bodyValues[p.partId]?.value || '' : '')).join('\n').trim()
      out.push({
        id: String(item.id),
        subject: String(item.subject || '(No Subject)'),
        to: mapParticipants(item.to),
        receivedAt: String(item.receivedAt || ''),
        textBody,
        htmlBody,
      })
    }
  }
  return out
}

export async function getEmailById(
  mailbox: MailboxConfig,
  emailId: string
): Promise<EmailDetail | null> {
  const jmapMailboxes = await getJmapMailboxes(mailbox)
  const { methodResponses } = await callJmap(mailbox, [
    [
      'Email/get',
      {
        ids: [emailId],
        properties: [
          'id',
          'threadId',
          'subject',
          'from',
          'to',
          'cc',
          'receivedAt',
          'preview',
          'keywords',
          'mailboxIds',
          'size',
          'textBody',
          'htmlBody',
          'bodyValues',
        ],
        fetchTextBodyValues: true,
        fetchHTMLBodyValues: true,
      },
      'g1',
    ],
  ])

  const list = (methodResponses.find((r) => r[2] === 'g1')?.[1]?.list as Record<string, unknown>[] | undefined) || []
  const item = list[0]
  if (!item) return null

  const keywords = (item.keywords as Record<string, boolean> | undefined) || {}
  const isRead = Boolean(keywords['$seen'])
  const isStarred = Boolean(keywords['$flagged'])
  const mbIds = (item.mailboxIds as Record<string, boolean> | undefined) || {}
  const bodyValues = (item.bodyValues as Record<string, { value?: string }> | undefined) || {}

  const textParts = (item.textBody as Array<{ partId?: string }> | undefined) || []
  const htmlParts = (item.htmlBody as Array<{ partId?: string }> | undefined) || []

  const textBody = textParts
    .map((p) => (p.partId ? bodyValues[p.partId]?.value || '' : ''))
    .join('\n')
    .trim()

  const htmlBody = htmlParts
    .map((p) => (p.partId ? bodyValues[p.partId]?.value || '' : ''))
    .join('\n')
    .trim()

  const sanitizedHtml = htmlBody ? sanitizeEmailHtml(htmlBody) : plainTextToHtml(textBody)

  return {
    id: String(item.id),
    mailboxId: mailbox.id,
    mailboxAddress: mailbox.address,
    threadId: item.threadId ? String(item.threadId) : undefined,
    subject: String(item.subject || '(No Subject)'),
    from: mapParticipants(item.from),
    to: mapParticipants(item.to),
    cc: mapParticipants(item.cc),
    receivedAt: String(item.receivedAt || ''),
    preview: String(item.preview || ''),
    isRead,
    isStarred,
    folder: resolveFolderFromIds(mbIds, jmapMailboxes, isStarred),
    textBody,
    htmlBody,
    sanitizedHtml,
    size: Number(item.size || 0),
  }
}

export async function getEmailForLookup(
  mailbox: MailboxConfig,
  emailId: string
): Promise<{ id: string; mailboxId: string; subject: string; receivedAt: string; textBody: string; htmlBody: string } | null> {
  const cacheKey = `${mailbox.id}:${emailId}`
  const cached = emailBodyCache.get(cacheKey)
  if (cached && Date.now() < cached.expiresAt) {
    return cached.data
  }
  const existing = emailBodyInFlight.get(cacheKey)
  if (existing) return existing

  const p = (async () => {
    try {
      const { methodResponses } = await callJmap(
        mailbox,
        [
          [
            'Email/get',
            {
              ids: [emailId],
              properties: ['id', 'subject', 'receivedAt', 'textBody', 'htmlBody', 'bodyValues'],
              fetchTextBodyValues: true,
              fetchHTMLBodyValues: true,
            },
            'g1',
          ],
        ],
        { retries: 1, timeoutMs: 8_000 }
      )

      const list = (methodResponses.find((r) => r[2] === 'g1')?.[1]?.list as Record<string, unknown>[] | undefined) || []
      const item = list[0]
      if (!item) {
        emailBodyCache.set(cacheKey, { data: null, expiresAt: Date.now() + 10_000 })
        return null
      }

      const bodyValues = (item.bodyValues as Record<string, { value?: string }> | undefined) || {}
      const textParts = (item.textBody as Array<{ partId?: string }> | undefined) || []
      const htmlParts = (item.htmlBody as Array<{ partId?: string }> | undefined) || []
      const textBody = textParts.map((part) => (part.partId ? bodyValues[part.partId]?.value || '' : '')).join('\n').trim()
      const htmlBody = htmlParts.map((part) => (part.partId ? bodyValues[part.partId]?.value || '' : '')).join('\n').trim()

      const data = {
        id: String(item.id),
        mailboxId: mailbox.id,
        subject: String(item.subject || '(No Subject)'),
        receivedAt: String(item.receivedAt || ''),
        textBody,
        htmlBody,
      }
      if (emailBodyCache.size >= EMAIL_BODY_MAX_CACHE) {
        const oldestKey = emailBodyCache.keys().next().value
        if (oldestKey) emailBodyCache.delete(oldestKey)
      }
      emailBodyCache.set(cacheKey, { data, expiresAt: Date.now() + EMAIL_BODY_TTL_MS })
      return data
    } finally {
      emailBodyInFlight.delete(cacheKey)
    }
  })()

  emailBodyInFlight.set(cacheKey, p)
  return p
}

const JMAP_MAX_SET = 500

export async function updateEmails(
  mailbox: MailboxConfig,
  ids: string[],
  action: BulkEmailAction
): Promise<void> {
  if (!ids.length) return

  if (action === 'destroy') {
    for (let i = 0; i < ids.length; i += JMAP_MAX_SET) {
      const chunk = ids.slice(i, i + JMAP_MAX_SET)
      await callJmap(mailbox, [['Email/set', { destroy: chunk }, 's1']])
    }
    return
  }

  const jmapMailboxes = (action === 'trash' || action === 'archive' || action === 'inbox')
    ? await getJmapMailboxes(mailbox)
    : []

  for (let i = 0; i < ids.length; i += JMAP_MAX_SET) {
    const chunk = ids.slice(i, i + JMAP_MAX_SET)
    const update: Record<string, Record<string, unknown>> = {}

    for (const id of chunk) {
      if (action === 'markRead') {
        update[id] = { 'keywords/$seen': true }
      } else if (action === 'markUnread') {
        update[id] = { 'keywords/$seen': null }
      } else if (action === 'star') {
        update[id] = { 'keywords/$flagged': true }
      } else if (action === 'unstar') {
        update[id] = { 'keywords/$flagged': null }
      } else if (action === 'trash' || action === 'archive' || action === 'inbox') {
        const targetBox = findMailboxByRole(jmapMailboxes, action)
        if (!targetBox) {
          throw new Error(`Mailbox folder '${action}' not found in Stalwart`)
        }
        update[id] = { mailboxIds: { [targetBox.id]: true } }
      }
    }

    await callJmap(mailbox, [['Email/set', { update }, 's1']])
  }
}

export async function emptyFolder(
  mailbox: MailboxConfig,
  folder: MailFolderRole,
  permanent: boolean,
  maxBatches = 10
): Promise<{ affected: number; hasMore: boolean }> {
  const jmapMailboxes = await getJmapMailboxes(mailbox, true)
  const filter: Record<string, unknown> = {}
  if (folder === 'starred') {
    filter.hasKeyword = '$flagged'
  } else {
    const box = findMailboxByRole(jmapMailboxes, folder)
    if (!box) return { affected: 0, hasMore: false }
    filter.inMailbox = box.id
  }

  let affected = 0
  let hasMore = false
  for (let batch = 0; batch < maxBatches; batch++) {
    const { methodResponses } = await callJmap(mailbox, [
      ['Email/query', { filter, limit: JMAP_MAX_SET }, 'q1'],
    ])
    const ids = (methodResponses.find((r) => r[2] === 'q1')?.[1]?.ids as string[] | undefined) || []
    if (!ids.length) {
      hasMore = false
      break
    }
    await updateEmails(mailbox, ids, permanent ? 'destroy' : 'trash')
    affected += ids.length
    if (ids.length < JMAP_MAX_SET) {
      hasMore = false
      break
    }
    hasMore = batch === maxBatches - 1
  }
  return { affected, hasMore }
}

export async function purgeOlderThan(
  mailbox: MailboxConfig,
  days: number,
  role: 'inbox' | 'trash'
): Promise<number> {
  const jmapMailboxes = await getJmapMailboxes(mailbox)
  const targetBox = findMailboxByRole(jmapMailboxes, role)
  if (!targetBox) return 0

  const filter: Record<string, unknown> = { inMailbox: targetBox.id }
  if (days > 0) {
    filter.before = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString()
  }
  let deleted = 0
  while (true) {
    const { methodResponses } = await callJmap(mailbox, [
      [
        'Email/query',
        {
          filter,
          limit: JMAP_MAX_SET,
        },
        'q1',
      ],
    ])

    const ids = (methodResponses.find((r) => r[2] === 'q1')?.[1]?.ids as string[] | undefined) || []
    if (!ids.length) break

    await callJmap(mailbox, [['Email/set', { destroy: ids }, 's1']])
    deleted += ids.length
    if (ids.length < JMAP_MAX_SET) break
  }
  return deleted
}

export async function purgeOlderThanMinutes(
  mailbox: MailboxConfig,
  minutes: number,
  role: 'inbox' | 'archive' | 'junk' | 'trash' = 'inbox',
  maxBatches = 10
): Promise<{ deleted: number; hasMore: boolean }> {
  const jmapMailboxes = await getJmapMailboxes(mailbox)
  const targetBox = findMailboxByRole(jmapMailboxes, role)
  if (!targetBox) return { deleted: 0, hasMore: false }

  const filter: Record<string, unknown> = { inMailbox: targetBox.id }
  if (minutes > 0) {
    filter.before = new Date(Date.now() - minutes * 60 * 1000).toISOString()
  }

  let deleted = 0
  let hasMore = false
  for (let batch = 0; batch < maxBatches; batch++) {
    const { methodResponses } = await callJmap(mailbox, [
      ['Email/query', { filter, limit: JMAP_MAX_SET }, 'q1'],
    ])
    const ids = (methodResponses.find((r) => r[2] === 'q1')?.[1]?.ids as string[] | undefined) || []
    if (!ids.length) {
      hasMore = false
      break
    }

    await callJmap(mailbox, [['Email/set', { destroy: ids }, 's1']])
    deleted += ids.length
    if (ids.length < JMAP_MAX_SET) {
      hasMore = false
      break
    }
    hasMore = batch === maxBatches - 1
  }
  return { deleted, hasMore }
}

export async function openStalwartEventStream(
  mailbox?: MailboxConfig | null,
  signal?: AbortSignal
): Promise<Response> {
  const session = await fetchJmapSession(mailbox)
  if (!session.eventSourceUrl) {
    throw new Error('Stalwart EventSource URL is not available.')
  }
  const url = session.eventSourceUrl
    .replace('{types}', 'Email,Mailbox')
    .replace('{closeafter}', 'no')
    .replace('{ping}', '25')

  return fetch(url, {
    headers: {
      Authorization: buildAuthHeader(mailbox),
      Accept: 'text/event-stream',
    },
    cache: 'no-store',
    signal,
  })
}
