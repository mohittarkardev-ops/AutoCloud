import { cookies, headers } from 'next/headers'
import { NextResponse } from 'next/server'
import { ObjectId } from 'mongodb'
import clientPromise from '@/lib/mongodb'
import type { MailboxConfig, RetentionPolicy } from './types'

const DB_NAME = 'automation_db'
const MAILBOXES_COLLECTION = 'mailboxes'
const SETTINGS_COLLECTION = 'email_settings'

const MAILBOXES_CACHE_TTL_MS = 30_000
let mailboxesCache: { list: MailboxConfig[]; expiresAt: number } | null = null
let mailboxesInFlight: Promise<MailboxConfig[]> | null = null

function invalidateMailboxesCache() {
  mailboxesCache = null
}

/**
 * Verifies either the dashboard `admin_session` cookie, `mail_session` cookie
 * (unless `adminOnly: true`), OR an optional `x-api-key` / `Authorization: Bearer <MAIL_API_KEY>` header.
 */
export async function requireEmailSession(opts?: { adminOnly?: boolean }): Promise<NextResponse | null> {
  const apiKey = (process.env.MAIL_API_KEY || '').trim()
  if (apiKey) {
    const hdrs = await headers()
    const xApiKey = hdrs.get('x-api-key')?.trim()
    const auth = hdrs.get('authorization')?.trim()
    const bearer = auth?.startsWith('Bearer ') ? auth.slice(7).trim() : ''
    if (xApiKey === apiKey || bearer === apiKey) {
      return null
    }
  }

  const cookieStore = await cookies()
  const isAdmin = cookieStore.get('admin_session')?.value === 'authenticated'
  const isEmployee = cookieStore.get('mail_session')?.value === 'authenticated'

  if (isAdmin || (!opts?.adminOnly && isEmployee)) {
    return null
  }

  return NextResponse.json(
    { success: false, message: 'Unauthorized' },
    { status: 401 }
  )
}

export async function listMailboxes(): Promise<MailboxConfig[]> {
  if (mailboxesCache && Date.now() < mailboxesCache.expiresAt) {
    return mailboxesCache.list
  }
  if (mailboxesInFlight) return mailboxesInFlight

  mailboxesInFlight = (async () => {
    try {
      const client = await clientPromise
      const db = client.db(DB_NAME)
      const docs = await db
        .collection(MAILBOXES_COLLECTION)
        .find({})
        .sort({ createdAt: 1 })
        .toArray()

      const list = docs.map((doc) => ({
        id: doc._id.toString(),
        label: String(doc.label || doc.address || 'Mailbox'),
        address: String(doc.address || ''),
        stalwartUsername: String(doc.stalwartUsername || doc.address || ''),
        stalwartPassword: doc.stalwartPassword ? String(doc.stalwartPassword) : undefined,
        active: doc.active !== false,
        createdAt: doc.createdAt ? new Date(doc.createdAt).toISOString() : new Date().toISOString(),
      }))
      mailboxesCache = { list, expiresAt: Date.now() + MAILBOXES_CACHE_TTL_MS }
      return list
    } finally {
      mailboxesInFlight = null
    }
  })()

  return mailboxesInFlight
}

export async function getMailboxById(id: string): Promise<MailboxConfig | null> {
  if (!id || !ObjectId.isValid(id)) return null
  const client = await clientPromise
  const db = client.db(DB_NAME)
  const doc = await db
    .collection(MAILBOXES_COLLECTION)
    .findOne({ _id: new ObjectId(id) })

  if (!doc) return null
  return {
    id: doc._id.toString(),
    label: String(doc.label || doc.address || 'Mailbox'),
    address: String(doc.address || ''),
    stalwartUsername: String(doc.stalwartUsername || doc.address || ''),
    stalwartPassword: doc.stalwartPassword ? String(doc.stalwartPassword) : undefined,
    active: doc.active !== false,
    createdAt: doc.createdAt ? new Date(doc.createdAt).toISOString() : new Date().toISOString(),
  }
}

export async function createMailbox(input: {
  label: string
  address: string
  stalwartUsername: string
  stalwartPassword?: string
}): Promise<MailboxConfig> {
  const client = await clientPromise
  const db = client.db(DB_NAME)
  const now = new Date()
  const doc = {
    label: input.label.trim(),
    address: input.address.trim().toLowerCase(),
    stalwartUsername: input.stalwartUsername.trim(),
    ...(input.stalwartPassword ? { stalwartPassword: input.stalwartPassword } : {}),
    active: true,
    createdAt: now,
  }
  const res = await db.collection(MAILBOXES_COLLECTION).insertOne(doc)
  invalidateMailboxesCache()
  return {
    id: res.insertedId.toString(),
    label: doc.label,
    address: doc.address,
    stalwartUsername: doc.stalwartUsername,
    stalwartPassword: doc.stalwartPassword,
    active: true,
    createdAt: now.toISOString(),
  }
}

export async function deleteMailbox(id: string): Promise<boolean> {
  if (!id || !ObjectId.isValid(id)) return false
  const client = await clientPromise
  const db = client.db(DB_NAME)
  const res = await db
    .collection(MAILBOXES_COLLECTION)
    .deleteOne({ _id: new ObjectId(id) })
  if (res.deletedCount > 0) invalidateMailboxesCache()
  return res.deletedCount > 0
}

export async function getRetentionPolicy(): Promise<RetentionPolicy> {
  const client = await clientPromise
  const db = client.db(DB_NAME)
  const doc = await db.collection(SETTINGS_COLLECTION).findOne({ key: 'retention' })
  if (!doc) {
    return {
      enabled: false,
      inboxRetentionDays: 30,
      trashRetentionDays: 7,
    }
  }
  return {
    enabled: Boolean(doc.enabled),
    inboxRetentionDays: Number(doc.inboxRetentionDays ?? 30),
    trashRetentionDays: Number(doc.trashRetentionDays ?? 7),
    lastRunAt: doc.lastRunAt ? new Date(doc.lastRunAt).toISOString() : undefined,
    lastDeletedCount: typeof doc.lastDeletedCount === 'number' ? doc.lastDeletedCount : undefined,
  }
}

export async function saveRetentionPolicy(
  policy: Partial<RetentionPolicy>
): Promise<RetentionPolicy> {
  const client = await clientPromise
  const db = client.db(DB_NAME)
  const current = await getRetentionPolicy()
  const updated: RetentionPolicy = {
    enabled: policy.enabled ?? current.enabled,
    inboxRetentionDays: Math.max(0, Number(policy.inboxRetentionDays ?? current.inboxRetentionDays)),
    trashRetentionDays: Math.max(0, Number(policy.trashRetentionDays ?? current.trashRetentionDays)),
    lastRunAt: policy.lastRunAt ?? current.lastRunAt,
    lastDeletedCount: policy.lastDeletedCount ?? current.lastDeletedCount,
  }
  await db.collection(SETTINGS_COLLECTION).updateOne(
    { key: 'retention' },
    { $set: { key: 'retention', ...updated, updatedAt: new Date() } },
    { upsert: true }
  )
  return updated
}
