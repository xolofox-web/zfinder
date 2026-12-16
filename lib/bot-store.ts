// lib/bot-store.ts
// Penyimpanan data bot memakai Supabase (Postgres).
//
// Env yang dibutuhkan (server saja, JANGAN pakai prefix NEXT_PUBLIC untuk key):
//   SUPABASE_URL                 (atau NEXT_PUBLIC_SUPABASE_URL)
//   SUPABASE_SERVICE_ROLE_KEY    (atau SUPABASE_SECRET_KEY untuk key baru "sb_secret_...")
//
// Skema tabel & fungsi ada di supabase-schema.sql (jalankan sekali di SQL Editor).
// Semua nama fungsi yang diekspor sama dengan versi Redis, jadi route.ts tidak perlu diubah.

import { createHash } from 'node:crypto'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import type { FindResult, SearchItem } from '@/lib/zfinder-api'

const SUPABASE_URL = (process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || '').replace(/\/$/, '')
const SUPABASE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY || ''
export const PERSISTENT = Boolean(SUPABASE_URL && SUPABASE_KEY)

export const SESSION_TTL = 30 * 60_000 // sesi berhenti setelah 30 menit tidak dipakai
export const REPORT_WARN = 2 // preset ditandai "dilaporkan mati" mulai dari sekian laporan
export const REPORT_HIDE = 5 // preset disembunyikan mulai dari sekian laporan

const CACHE_FOUND_SEC = 60 * 60 // cache hasil yang ada preset-nya: 1 jam (URL video bisa kedaluwarsa)
const CACHE_EMPTY_SEC = 10 * 60 // cache hasil kosong: 10 menit (pembuat video bisa menambah link)
const QUERY_CACHE_SEC = 15 * 60 // cache hasil pencarian: 15 menit
const H = 3600_000
const PAGE = 1000 // batas baris per permintaan di Supabase (PostgREST)
const COUNTERS = ['find', 'find_ok', 'find_empty', 'search', 'start', 'report', 'error', 'cache_hit'] as const

// ======================================================================
// Klien Supabase & helper
// ======================================================================

const g = globalThis as unknown as { __zfDb?: SupabaseClient }

function db(): SupabaseClient {
  if (!PERSISTENT) {
    throw new Error('[bot-store] Supabase belum dikonfigurasi (isi SUPABASE_URL dan SUPABASE_SERVICE_ROLE_KEY)')
  }
  return (g.__zfDb ??= createClient(SUPABASE_URL, SUPABASE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
    // Next.js bisa meng-cache fetch; data bot harus selalu segar.
    global: { fetch: (input, init) => fetch(input, { ...init, cache: 'no-store' }) },
  }))
}

function fail(error: { message: string } | null, what: string) {
  if (error) throw new Error(`[bot-store] ${what}: ${error.message}`)
}

const iso = (ms: number) => new Date(ms).toISOString()
const sha = (s: string) => createHash('sha1').update(s).digest('hex')
// Tanggal menurut WIB (UTC+7); offsetDays = berapa hari ke belakang
const dayKey = (offsetDays = 0) => new Date(Date.now() + 7 * H - offsetDays * 24 * H).toISOString().slice(0, 10)

// Ambil semua nilai satu kolom angka (dipecah per halaman supaya tidak terpotong di 1000 baris).
async function fetchAllIds(table: string, col: string, where?: (q: any) => any): Promise<number[]> {
  const out: number[] = []
  for (let from = 0; ; from += PAGE) {
    let q: any = db().from(table).select(col)
    if (where) q = where(q)
    const { data, error } = await q.order(col).range(from, from + PAGE - 1)
    fail(error, `baca ${table}`)
    const rows = (data ?? []) as Record<string, number>[]
    for (const r of rows) out.push(Number(r[col]))
    if (rows.length < PAGE) break
  }
  return out
}

async function countRows(table: string, where?: (q: any) => any): Promise<number> {
  let q: any = db().from(table).select('*', { count: 'exact', head: true })
  if (where) q = where(q)
  const { count, error } = await q
  fail(error, `hitung ${table}`)
  return count ?? 0
}

// ---- kunci sementara (mencegah pemrosesan ganda) ----

// true kalau kunci berhasil diambil; false kalau masih dipegang proses lain.
export async function tryLock(key: string, sec: number): Promise<boolean> {
  const now = Date.now()
  const { data, error } = await db().rpc('bot_try_lock', {
    p_key: `lock:${key}`,
    p_now: iso(now),
    p_expires: iso(now + sec * 1000),
  })
  fail(error, 'tryLock')
  return data === true
}

export async function unlock(key: string) {
  const { error } = await db().rpc('bot_take', { p_key: `lock:${key}`, p_now: iso(Date.now()) })
  fail(error, 'unlock')
}

// ---- key-value dengan kedaluwarsa (tabel bot_kv) ----

async function kvGet<T>(key: string): Promise<T | null> {
  const { data, error } = await db()
    .from('bot_kv')
    .select('value')
    .eq('key', key)
    .gt('expires_at', iso(Date.now()))
    .maybeSingle()
  fail(error, 'baca kv')
  return data ? (data.value as T) : null
}

async function kvSet(key: string, value: unknown, sec: number) {
  const { error } = await db()
    .from('bot_kv')
    .upsert({ key, value, expires_at: iso(Date.now() + sec * 1000) }, { onConflict: 'key' })
  fail(error, 'tulis kv')
}

// ======================================================================
// Pengguna
// ======================================================================

export async function touchUser(chatId: number) {
  const { error } = await db().from('bot_users').upsert({ chat_id: chatId, last_seen: iso(Date.now()) }, { onConflict: 'chat_id' })
  fail(error, 'touchUser')
}

export async function removeUser(chatId: number) {
  const { error } = await db().from('bot_users').delete().eq('chat_id', chatId)
  fail(error, 'removeUser')
}

export async function listUsers(): Promise<number[]> {
  return fetchAllIds('bot_users', 'chat_id')
}

export async function userCount(): Promise<number> {
  return countRows('bot_users')
}

export async function recentUsers(n: number): Promise<{ id: number; last: number }[]> {
  const { data, error } = await db()
    .from('bot_users')
    .select('chat_id,last_seen')
    .order('last_seen', { ascending: false })
    .limit(n)
  fail(error, 'recentUsers')
  return (data ?? []).map((r) => ({ id: Number(r.chat_id), last: Date.parse(r.last_seen) }))
}

// ======================================================================
// Statistik
// ======================================================================

export async function incr(name: string) {
  const { error } = await db().rpc('bot_incr', { p_day: dayKey(), p_name: name })
  fail(error, 'incr')
}

export async function getStats() {
  const day = dayKey()
  const now = Date.now()
  const [counterRes, users, active24h, live, blocked] = await Promise.all([
    db().from('bot_counters').select('day,name,value').in('day', ['total', day]),
    countRows('bot_users'),
    countRows('bot_users', (q) => q.gte('last_seen', iso(now - 24 * H))),
    liveSessions(),
    countRows('bot_blocked'),
  ])
  fail(counterRes.error, 'getStats')

  const zero = () => Object.fromEntries(COUNTERS.map((n) => [n, 0])) as Record<string, number>
  const total = zero()
  const today = zero()
  for (const r of counterRes.data ?? []) {
    const target = r.day === 'total' ? total : today
    if (r.name in target) target[r.name] = Number(r.value)
  }

  return { day, users, active24h, live, blocked, total, today }
}

// Ringkasan per hari, dari yang terlama ke terbaru.
export async function getDaily(days: number) {
  const list = Array.from({ length: days }, (_, i) => dayKey(days - 1 - i))
  const names = ['find', 'search', 'start'] as const
  const { data, error } = await db().from('bot_counters').select('day,name,value').in('day', list).in('name', [...names])
  fail(error, 'getDaily')

  const map = new Map<string, number>()
  for (const r of data ?? []) map.set(`${r.day}|${r.name}`, Number(r.value))
  return list.map((day) => ({
    day,
    find: map.get(`${day}|find`) ?? 0,
    search: map.get(`${day}|search`) ?? 0,
    start: map.get(`${day}|start`) ?? 0,
  }))
}

// ======================================================================
// Sesi (last_active = waktu aktivitas terakhir)
// ======================================================================

export async function sessionStart(chatId: number) {
  const { error } = await db().rpc('bot_session_start', { p_chat: chatId, p_now: iso(Date.now()) })
  fail(error, 'sessionStart')
}

// Hentikan sesi + tandai "sudah diberi tahu" supaya tidak dikirimi pemberitahuan dobel.
export async function sessionStop(chatId: number) {
  const { error } = await db().rpc('bot_session_stop', { p_chat: chatId })
  fail(error, 'sessionStop')
}

// true kalau sesi aktif; sekaligus memperpanjang masa aktifnya.
export async function sessionTouch(chatId: number): Promise<boolean> {
  const now = Date.now()
  const { data, error } = await db().rpc('bot_session_touch', {
    p_chat: chatId,
    p_now: iso(now),
    p_cutoff: iso(now - SESSION_TTL),
  })
  fail(error, 'sessionTouch')
  return data === true
}

export async function liveSessions(): Promise<number> {
  return countRows('bot_sessions', (q) => q.gte('last_active', iso(Date.now() - SESSION_TTL)))
}

// Sesi yang sudah lewat 30 menit tapi belum diberi tahu (dipakai cron).
export async function expiredSessions(limit: number): Promise<number[]> {
  const { data, error } = await db()
    .from('bot_sessions')
    .select('chat_id')
    .lt('last_active', iso(Date.now() - SESSION_TTL))
    .order('last_active', { ascending: true })
    .limit(limit)
  fail(error, 'expiredSessions')
  return (data ?? []).map((r) => Number(r.chat_id))
}

export async function wasNotified(chatId: number): Promise<boolean> {
  const { data, error } = await db().from('bot_notified').select('chat_id').eq('chat_id', chatId).maybeSingle()
  fail(error, 'wasNotified')
  return data !== null
}

export async function markNotified(chatId: number) {
  const { error } = await db().from('bot_notified').upsert({ chat_id: chatId }, { onConflict: 'chat_id', ignoreDuplicates: true })
  fail(error, 'markNotified')
}

// ======================================================================
// Blokir pengguna & mode perawatan
// ======================================================================

export async function blockUser(id: number) {
  const { error } = await db().from('bot_blocked').upsert({ chat_id: id }, { onConflict: 'chat_id', ignoreDuplicates: true })
  fail(error, 'blockUser')
}

export async function unblockUser(id: number) {
  const { error } = await db().from('bot_blocked').delete().eq('chat_id', id)
  fail(error, 'unblockUser')
}

export async function isBlocked(id: number): Promise<boolean> {
  const { data, error } = await db().from('bot_blocked').select('chat_id').eq('chat_id', id).maybeSingle()
  fail(error, 'isBlocked')
  return data !== null
}

export async function listBlocked(): Promise<number[]> {
  return fetchAllIds('bot_blocked', 'chat_id')
}

export async function isMaintenance(): Promise<boolean> {
  const { data, error } = await db().from('bot_settings').select('value').eq('key', 'maint').maybeSingle()
  fail(error, 'isMaintenance')
  return data?.value === '1'
}

export async function setMaintenance(on: boolean) {
  if (on) {
    const { error } = await db().from('bot_settings').upsert({ key: 'maint', value: '1' }, { onConflict: 'key' })
    fail(error, 'setMaintenance')
  } else {
    const { error } = await db().from('bot_settings').delete().eq('key', 'maint')
    fail(error, 'setMaintenance')
  }
}

// true kalau pengguna ini boleh diberi pemberitahuan perawatan (maksimal sekali per 10 menit).
export async function shouldNotifyMaint(chatId: number): Promise<boolean> {
  const now = Date.now()
  const { data, error } = await db().rpc('bot_try_lock', {
    p_key: `mn:${chatId}`,
    p_now: iso(now),
    p_expires: iso(now + 600_000),
  })
  fail(error, 'shouldNotifyMaint')
  return data === true
}

// ======================================================================
// Referensi preset & laporan preset mati
// ======================================================================
// callback_data Telegram dibatasi 64 byte, jadi data preset disimpan di sini
// dan tombol hanya membawa id pendek.

type Ref = { url: string; videoUrl: string; author: string }

export async function saveRef(ref: Ref): Promise<string> {
  const id = Math.random().toString(36).slice(2, 10)
  await kvSet(`ref:${id}`, ref, 48 * 3600)
  return id
}

const reportId = (url: string) => sha(url).slice(0, 10)

export async function addReport(
  refId: string,
  userId: number
): Promise<{ added: boolean; count: number; url: string; videoUrl: string } | null> {
  const ref = await kvGet<Ref>(`ref:${refId}`)
  if (!ref) return null

  const { data, error } = await db().rpc('bot_add_report', {
    p_id: reportId(ref.url),
    p_url: ref.url,
    p_video_url: ref.videoUrl ?? '',
    p_author: ref.author ?? '',
    p_user: userId,
    p_now: iso(Date.now()),
  })
  fail(error, 'addReport')
  const row = (data as { r_added: boolean; r_count: number }[] | null)?.[0]
  if (!row) return null
  return { added: row.r_added, count: Number(row.r_count), url: ref.url, videoUrl: ref.videoUrl }
}

export async function listReports(limit: number) {
  const { data, count, error } = await db()
    .from('bot_reports')
    .select('id,url,video_url,author,report_count,last_at', { count: 'exact' })
    .order('report_count', { ascending: false })
    .order('last_at', { ascending: false })
    .limit(limit)
  fail(error, 'listReports')
  return {
    total: count ?? 0,
    items: (data ?? []).map((r) => ({
      id: String(r.id),
      url: String(r.url),
      videoUrl: String(r.video_url),
      author: String(r.author),
      count: Number(r.report_count),
      last: Date.parse(r.last_at),
    })),
  }
}

// Jumlah laporan per URL preset (untuk menandai / menyembunyikan preset).
export async function reportCounts(urls: string[]): Promise<Record<string, number>> {
  const out: Record<string, number> = {}
  if (urls.length === 0) return out
  const ids = [...new Set(urls.map(reportId))]
  const { data, error } = await db().from('bot_reports').select('id,report_count').in('id', ids)
  fail(error, 'reportCounts')
  const byId = new Map((data ?? []).map((r) => [String(r.id), Number(r.report_count)]))
  for (const u of urls) out[u] = byId.get(reportId(u)) ?? 0
  return out
}

export async function deleteReport(id: string) {
  const { error } = await db().from('bot_reports').delete().eq('id', id)
  fail(error, 'deleteReport')
}

export async function clearReports() {
  const { error } = await db().from('bot_reports').delete().neq('id', '')
  fail(error, 'clearReports')
}

// ======================================================================
// Cache hasil (link video & pencarian)
// ======================================================================

// Buang protokol, query (parameter pelacak), dan hash supaya link yang sama dikenali sama.
export function normalizeUrl(u: string): string {
  try {
    const x = new URL(u.trim())
    return `${x.hostname.toLowerCase()}${x.pathname.replace(/\/+$/, '')}`
  } catch {
    return u.trim().toLowerCase()
  }
}

const findKey = (url: string) => `find:${sha(normalizeUrl(url)).slice(0, 20)}`
const queryKey = (q: string) => `q:${sha(q.trim().toLowerCase()).slice(0, 20)}`

export async function getFindCache(url: string): Promise<FindResult | null> {
  return kvGet<FindResult>(findKey(url))
}

export async function setFindCache(url: string, result: FindResult) {
  await kvSet(findKey(url), result, result.presets.length > 0 ? CACHE_FOUND_SEC : CACHE_EMPTY_SEC)
}

export async function getQueryCache(query: string): Promise<SearchItem[] | null> {
  return kvGet<SearchItem[]>(queryKey(query))
}

export async function setQueryCache(query: string, items: SearchItem[]) {
  await kvSet(queryKey(query), items, QUERY_CACHE_SEC)
}

// ======================================================================
// Halaman hasil pencarian per chat
// ======================================================================

export async function saveSearch(chatId: number, query: string, items: SearchItem[]) {
  await kvSet(`search:${chatId}`, { query, items }, 30 * 60)
}

export async function getSearch(chatId: number) {
  return kvGet<{ query: string; items: SearchItem[] }>(`search:${chatId}`)
}

// ======================================================================
// Broadcast
// ======================================================================

export async function setPending(chatId: number, text: string) {
  await kvSet(`bc:${chatId}`, text, 600)
}

export async function takePending(chatId: number): Promise<string | null> {
  const { data, error } = await db().rpc('bot_take', { p_key: `bc:${chatId}`, p_now: iso(Date.now()) })
  fail(error, 'takePending')
  return typeof data === 'string' ? data : null
}

const sentHash = (body: string) => sha(body).slice(0, 16)

// Siapa saja yang sudah menerima pengumuman ini (supaya kirim ulang hanya ke sisanya).
export async function sentSet(body: string): Promise<Set<number>> {
  const h = sentHash(body)
  return new Set(await fetchAllIds('bot_sent', 'user_id', (q) => q.eq('hash', h)))
}

// true kalau pengguna ini sudah menerima pengumuman ini.
export async function wasSent(body: string, userId: number): Promise<boolean> {
  const { data, error } = await db()
    .from('bot_sent')
    .select('user_id')
    .eq('hash', sentHash(body))
    .eq('user_id', userId)
    .maybeSingle()
  fail(error, 'wasSent')
  return data !== null
}

export async function markSent(body: string, userId: number) {
  const { error } = await db()
    .from('bot_sent')
    .upsert({ hash: sentHash(body), user_id: userId }, { onConflict: 'hash,user_id', ignoreDuplicates: true })
  fail(error, 'markSent')
}

// ======================================================================
// Pembersihan (cache kedaluwarsa, counter > 40 hari, catatan broadcast > 7 hari)
// ======================================================================

export async function cleanup() {
  const { error } = await db().rpc('bot_cleanup')
  fail(error, 'cleanup')
}
