export type MailFolderRole = 'inbox' | 'starred' | 'archive' | 'junk' | 'trash'

export interface MailboxConfig {
  id: string
  label: string
  address: string
  stalwartUsername: string
  stalwartPassword?: string
  active: boolean
  createdAt: string
}

export interface FolderCounts {
  inbox: { total: number; unread: number }
  starred: { total: number; unread: number }
  archive: { total: number; unread: number }
  junk: { total: number; unread: number }
  trash: { total: number; unread: number }
}

export interface EmailParticipant {
  name: string
  email: string
}

export interface EmailSummary {
  id: string
  mailboxId: string
  mailboxAddress: string
  threadId?: string
  subject: string
  from: EmailParticipant[]
  to: EmailParticipant[]
  receivedAt: string
  preview: string
  isRead: boolean
  isStarred: boolean
  folder: MailFolderRole
}

export interface EmailDetail extends EmailSummary {
  cc: EmailParticipant[]
  textBody: string
  htmlBody: string
  sanitizedHtml: string
  size: number
}

export interface SearchFilters {
  q?: string
  from?: string
  subject?: string
  dateFrom?: string
  dateTo?: string
  folder?: MailFolderRole
  limit?: number
  offset?: number
}

export type BulkEmailAction =
  | 'markRead'
  | 'markUnread'
  | 'star'
  | 'unstar'
  | 'trash'
  | 'archive'
  | 'inbox'
  | 'destroy'

export interface RetentionPolicy {
  enabled: boolean
  inboxRetentionDays: number
  trashRetentionDays: number
  lastRunAt?: string
  lastDeletedCount?: number
}
