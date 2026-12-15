// lib/bot-store.ts
// Penyimpanan data bot: pengguna, statistik, laporan preset, cache pencarian.
//
// Implementasi ini memakai MEMORI server (globalThis), jadi data bisa hilang saat
// server restart / cold start / pindah instance (serverless). Untuk data permanen,
// ganti isi fungsi-fungsi di bawah dengan Redis/Upstash/database. Semua fungsi sudah
// async dan antarmukanya tidak perlu berubah. Setelah diganti, set PERSISTENT = true.

import type { SearchItem } from '@/lib/zfinder-api'

export const PERSISTENT = false

const H = 3600_000
const COUNTER_NAMES = ['find', 'find_ok', 'find_empty', 'search', 'start', 'report', 'error'] as const

type RefEntry = { url: string; videoUrl: string; author: string; ts: number }
type ReportEntry = {
  url: string
  videoUrl: string
  author: string
  users: Set<number>
  last: number
}

type Db = {
  users: Map<number, { first: number; last: number }>
  counters: Map<string, number>
  refs: Map<string, RefEntry>
  reports: Map<string, ReportEntry> // kunci = URL preset
  searches: Map<number, { query: string; items: SearchItem[]; ts: number }>
  pending: Map<number, { text: string; ts: number }>
  sent: Map<string, Set<number>> // teks broadcast -> pengguna yang sudah menerima
}

const g = globalThis as unknown as { __zfDb?: Db }
const db: Db = (g.__zfDb ??= {
  users: new Map(),
  counters: new Map(),
  refs: new Map(),
  reports: new Map(),
  searches: new Map(),
  pending: new Map(),
  sent: new Map(),
})

// Tanggal menurut WIB (UTC+7)
const dayKey = () => new Date(Date.now() + 7 * H).toISOString().slice(0, 10)

// ---------- pengguna ----------

export async function touchUser(chatId: number) {
  const now = Date.now()
  const u = db.users.get(chatId)
  db.users.set(chatId, { first: u?.first ?? now, last: now })
}

export async function removeUser(chatId: number) {
  db.users.delete(chatId)
}

export async function listUsers(): Promise<number[]> {
  return [...db.users.keys()]
}

// ---------- statistik ----------

export async function incr(name: string) {
  for (const key of [`total:${name}`, `${dayKey()}:${name}`]) {
    db.counters.set(key, (db.counters.get(key) ?? 0) + 1)
  }
}

export async function getStats() {
  const day = dayKey()
  const pick = (prefix: string) =>
    Object.fromEntries(COUNTER_NAMES.map((n) => [n, db.counters.get(`${prefix}:${n}`) ?? 0])) as Record<string, number>

  const now = Date.now()
  let active24h = 0
  for (const u of db.users.values()) if (now - u.last < 24 * H) active24h++

  return { day, users: db.users.size, active24h, today: pick(day), total: pick('total') }
}

// ---------- referensi preset (untuk tombol Laporkan) ----------
// callback_data Telegram dibatasi 64 byte, jadi URL preset disimpan di sini
// dan tombol hanya membawa id pendek.

export async function saveRef(ref: { url: string; videoUrl: string; author: string }): Promise<string> {
  const now = Date.now()
  for (const [k, v] of db.refs) if (now - v.ts > 48 * H) db.refs.delete(k)
  while (db.refs.size >= 2000) db.refs.delete(db.refs.keys().next().value as string)
  const id = Math.random().toString(36).slice(2, 10)
  db.refs.set(id, { ...ref, ts: now })
  return id
}

// ---------- laporan preset mati ----------

export async function addReport(
  refId: string,
  userId: number
): Promise<{ added: boolean; count: number; url: string; videoUrl: string } | null> {
  const ref = db.refs.get(refId)
  if (!ref) return null

  const entry = db.reports.get(ref.url) ?? {
    url: ref.url,
    videoUrl: ref.videoUrl,
    author: ref.author,
    users: new Set<number>(),
    last: 0,
  }
  const added = !entry.users.has(userId)
  if (added) {
    entry.users.add(userId)
    entry.last = Date.now()
  }
  db.reports.set(ref.url, entry)
  while (db.reports.size > 300) db.reports.delete(db.reports.keys().next().value as string)

  return { added, count: entry.users.size, url: ref.url, videoUrl: ref.videoUrl }
}

export async function listReports(limit: number) {
  const all = [...db.reports.values()].sort((a, b) => b.users.size - a.users.size || b.last - a.last)
  return {
    total: all.length,
    items: all.slice(0, limit).map((r) => ({ url: r.url, videoUrl: r.videoUrl, author: r.author, count: r.users.size })),
  }
}

// ---------- cache hasil pencarian (untuk halaman berikutnya) ----------

export async function saveSearch(chatId: number, query: string, items: SearchItem[]) {
  const now = Date.now()
  for (const [k, v] of db.searches) if (now - v.ts > 30 * 60_000) db.searches.delete(k)
  db.searches.set(chatId, { query, items, ts: now })
}

export async function getSearch(chatId: number) {
  const s = db.searches.get(chatId)
  if (!s || Date.now() - s.ts > 30 * 60_000) return null
  return s
}

// ---------- broadcast yang menunggu konfirmasi ----------

export async function setPending(chatId: number, text: string) {
  db.pending.set(chatId, { text, ts: Date.now() })
}

export async function takePending(chatId: number): Promise<string | null> {
  const p = db.pending.get(chatId)
  db.pending.delete(chatId)
  return p && Date.now() - p.ts < 10 * 60_000 ? p.text : null
}

export async function wasSent(key: string, userId: number): Promise<boolean> {
  return db.sent.get(key)?.has(userId) ?? false
}

export async function markSent(key: string, userId: number) {
  let set = db.sent.get(key)
  if (!set) {
    set = new Set()
    db.sent.set(key, set)
    while (db.sent.size > 20) db.sent.delete(db.sent.keys().next().value as string)
  }
  set.add(userId)
}
