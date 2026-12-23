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
import { errorMessage, redactText } from './error-redact'
import { notifyOwner } from './error-notify'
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
const COUNTERS = ['find', 'find_ok', 'find_empty', 'search', 'start', 'report', 'error', 'cache_hit', 'dead_auto', 'fav_add', 'feedback', 'link_check'] as const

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

export type Who = { username?: string; name?: string }

export async function touchUser(chatId: number, who?: Who) {
  const base = { chat_id: chatId, last_seen: iso(Date.now()) }
  const row: Record<string, unknown> = { ...base }
  if (who?.username !== undefined) row.username = who.username.slice(0, 64)
  if (who?.name !== undefined) row.first_name = who.name.slice(0, 64)

  let { error } = await db().from('bot_users').upsert(row, { onConflict: 'chat_id' })
  // Kolom baru belum ada (skema SQL belum dijalankan ulang)? Simpan data dasarnya saja.
  if (error && Object.keys(row).length > 2) {
    ;({ error } = await db().from('bot_users').upsert(base, { onConflict: 'chat_id' }))
  }
  fail(error, 'touchUser')
}

// Dipakai khusus untuk /start: true kalau chatId ini SUDAH pernah tercatat (bukan pengguna baru).
// Dicek sebelum touchUser() supaya tidak keduluan ter-upsert (baru dipanggil dari /start, bukan tiap pesan).
export async function isKnownUser(chatId: number): Promise<boolean> {
  const { data, error } = await db().from('bot_users').select('chat_id').eq('chat_id', chatId).maybeSingle()
  fail(error, 'isKnownUser')
  return data !== null
}

// Tambah hitungan aktivitas satu pengguna (untuk "Info Pengguna").
export async function userHit(chatId: number, kind: 'find' | 'search') {
  const { error } = await db().rpc('bot_user_hit', { p_chat: chatId, p_kind: kind })
  fail(error, 'userHit')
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

export type BotErrorSource =
  | 'telegram_webhook'
  | 'api_find'
  | 'api_search'
  | 'api_preset'
  | 'api_trace'
  | 'api_media'
  | 'api_video_proxy'
  | 'cron_sessions'
  | 'cron_check_favorites'
  | 'telegram_setup'

/**
 * Simpan error ke public.bot_errors. Pesan sudah di-redact dan dipotong.
 * Fungsi ini tidak throw: kegagalan logging tidak boleh menggagalkan respons.
 * Route wajib mengirim path saja (tanpa query string) untuk field `route`.
 */
export async function logBotError(input: {
  source: BotErrorSource
  functionName: string
  error: unknown
  route?: string | null
  httpStatus?: number | null
  requestId?: string | null
  environment?: string | null
}): Promise<void> {
  if (!PERSISTENT) return

  const message = redactText(errorMessage(input.error), 1000)
  if (!message) return

  const notification = notifyOwner({
    source: input.source,
    functionName: input.functionName,
    message,
  }).catch(() => undefined)

  try {
    const routePath = input.route ? input.route.split('?')[0].slice(0, 200) : null
    const { error } = await db().from('bot_errors').insert({
      environment: input.environment ?? process.env.VERCEL_ENV ?? 'local',
      source: input.source,
      function_name: input.functionName.slice(0, 120),
      route: routePath,
      error_name: input.error instanceof Error ? input.error.name.slice(0, 80) : null,
      message,
      http_status: input.httpStatus ?? null,
      request_id: input.requestId ? input.requestId.slice(0, 200) : null,
    })

    if (error) {
      console.error('[bot-error-log] gagal menyimpan:', redactText(error.message, 300))
    }
  } catch (e) {
    console.error('[bot-error-log] gagal menyimpan:', redactText(errorMessage(e), 300))
  } finally {
    await notification
  }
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

export type Ref = { url: string; videoUrl: string; author: string }

export async function saveRef(ref: Ref): Promise<string> {
  const id = Math.random().toString(36).slice(2, 10)
  await kvSet(`ref:${id}`, ref, 48 * 3600)
  return id
}

const reportId = (url: string) => sha(url).slice(0, 10)

export async function getRef(refId: string): Promise<Ref | null> {
  return kvGet<Ref>(`ref:${refId}`)
}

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

// sid = id pencarian (dibawa tombol Prev/Next). Tiap pencarian punya tempat sendiri,
// jadi pesan lama tidak tertimpa hasil pencarian yang lebih baru.
const searchKey = (chatId: number, sid?: string) => (sid ? `search:${chatId}:${sid}` : `search:${chatId}`)

export async function saveSearch(chatId: number, query: string, items: SearchItem[], sid?: string) {
  await kvSet(searchKey(chatId, sid), { query, items }, 30 * 60)
}

export async function getSearch(chatId: number, sid?: string) {
  return kvGet<{ query: string; items: SearchItem[] }>(searchKey(chatId, sid))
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


// ======================================================================
// Favorit
// ======================================================================

const FAV_MAX = 50
export const favIdOf = (url: string) => sha(url).slice(0, 10)

export type FavItem = { id: string; url: string; videoUrl: string; author: string; at: string }

// Satu preset hanya bisa tersimpan sekali per pengguna (kunci utama chat_id + id).
export async function addFavorite(chatId: number, ref: Ref): Promise<'added' | 'exists' | 'full'> {
  const id = favIdOf(ref.url)
  const { data: found, error: e1 } = await db()
    .from('bot_favorites')
    .select('id')
    .eq('chat_id', chatId)
    .eq('id', id)
    .maybeSingle()
  fail(e1, 'addFavorite')
  if (found) return 'exists'

  const total = await countRows('bot_favorites', (q) => q.eq('chat_id', chatId))
  if (total >= FAV_MAX) return 'full'

  const { error } = await db().from('bot_favorites').upsert(
    {
      chat_id: chatId,
      id,
      url: ref.url,
      video_url: ref.videoUrl ?? '',
      author: ref.author ?? '',
      created_at: iso(Date.now()),
    },
    { onConflict: 'chat_id,id', ignoreDuplicates: true }
  )
  fail(error, 'addFavorite')
  return 'added'
}

// Daftar favorit terbaru dulu. offset dipakai untuk halaman berikutnya.
export async function listFavorites(
  chatId: number,
  limit = 10,
  offset = 0
): Promise<{ total: number; items: FavItem[] }> {
  const [total, res] = await Promise.all([
    countRows('bot_favorites', (q) => q.eq('chat_id', chatId)),
    db()
      .from('bot_favorites')
      .select('id,url,video_url,author,created_at')
      .eq('chat_id', chatId)
      .order('created_at', { ascending: false })
      .range(offset, offset + limit - 1),
  ])
  fail(res.error, 'listFavorites')
  const items = (res.data ?? []).map((r: any) => ({
    id: String(r.id),
    url: String(r.url),
    videoUrl: String(r.video_url ?? ''),
    author: String(r.author ?? ''),
    at: String(r.created_at),
  }))
  return { total, items }
}

// Dari daftar URL preset, mana saja yang sudah ada di favorit pengguna ini.
export async function favoriteUrls(chatId: number, urls: string[]): Promise<Set<string>> {
  const out = new Set<string>()
  if (urls.length === 0) return out
  const ids = [...new Set(urls.map(favIdOf))]
  const { data, error } = await db().from('bot_favorites').select('id').eq('chat_id', chatId).in('id', ids)
  fail(error, 'favoriteUrls')
  const have = new Set((data ?? []).map((r: any) => String(r.id)))
  for (const u of urls) if (have.has(favIdOf(u))) out.add(u)
  return out
}

export async function removeFavorite(chatId: number, id: string) {
  const { error } = await db().from('bot_favorites').delete().eq('chat_id', chatId).eq('id', id)
  fail(error, 'removeFavorite')
}

export async function clearFavorites(chatId: number) {
  const { error } = await db().from('bot_favorites').delete().eq('chat_id', chatId)
  fail(error, 'clearFavorites')
}

// ======================================================================
// Riwayat
// ======================================================================

const histId = (videoUrl: string) => sha(normalizeUrl(videoUrl)).slice(0, 10)

export type HistItem = { id: string; videoUrl: string; author: string; title: string; presets: number; at: string }

// Dipanggil tiap video berhasil dibuka; kalau sudah ada, waktunya diperbarui (naik ke paling atas).
export async function addHistory(chatId: number, h: { videoUrl: string; author: string; title?: string; presets: number }) {
  const { error } = await db().from('bot_history').upsert(
    {
      chat_id: chatId,
      id: histId(h.videoUrl),
      video_url: h.videoUrl,
      author: h.author ?? '',
      title: h.title ?? '',
      presets: h.presets,
      found_at: iso(Date.now()),
    },
    { onConflict: 'chat_id,id' }
  )
  fail(error, 'addHistory')
}

export async function listHistory(
  chatId: number,
  limit = 10,
  offset = 0
): Promise<{ total: number; items: HistItem[] }> {
  const [total, res] = await Promise.all([
    countRows('bot_history', (q) => q.eq('chat_id', chatId)),
    db()
      .from('bot_history')
      .select('id,video_url,author,title,presets,found_at')
      .eq('chat_id', chatId)
      .order('found_at', { ascending: false })
      .range(offset, offset + limit - 1),
  ])
  fail(res.error, 'listHistory')
  const items = (res.data ?? []).map((r: any) => ({
    id: String(r.id),
    videoUrl: String(r.video_url),
    author: String(r.author ?? ''),
    title: String(r.title ?? ''),
    presets: Number(r.presets ?? 0),
    at: String(r.found_at),
  }))
  return { total, items }
}

export async function getHistoryVideo(chatId: number, id: string): Promise<string | null> {
  const { data, error } = await db()
    .from('bot_history')
    .select('video_url')
    .eq('chat_id', chatId)
    .eq('id', id)
    .maybeSingle()
  fail(error, 'getHistoryVideo')
  return data ? String(data.video_url) : null
}

export async function removeHistory(chatId: number, id: string) {
  const { error } = await db().from('bot_history').delete().eq('chat_id', chatId).eq('id', id)
  fail(error, 'removeHistory')
}

export async function clearHistory(chatId: number) {
  const { error } = await db().from('bot_history').delete().eq('chat_id', chatId)
  fail(error, 'clearHistory')
}

// ======================================================================
// Populer (pencarian & video yang paling sering dipakai 7 hari terakhir)
// ======================================================================

export type TrendItem = { term: string; label: string; url: string; hits: number }
export type Trending = { q: TrendItem[]; v: TrendItem[] }

export async function trackTrend(kind: 'q' | 'v', term: string, label: string, url = '') {
  const { error } = await db().rpc('bot_trend_hit', {
    p_day: dayKey(),
    p_kind: kind,
    p_term: term.slice(0, 200),
    p_label: label.slice(0, 120),
    p_url: url.slice(0, 500),
  })
  fail(error, 'trackTrend')
}

async function trendTop(kind: 'q' | 'v', limit: number): Promise<TrendItem[]> {
  const { data, error } = await db().rpc('bot_trend_top', { p_since: dayKey(6), p_kind: kind, p_limit: limit })
  fail(error, 'trendTop')
  return ((data ?? []) as any[]).map((r) => ({
    term: String(r.t_term),
    label: String(r.t_label || r.t_term),
    url: String(r.t_url ?? ''),
    hits: Number(r.t_hits),
  }))
}

// Di-cache 10 menit; tombol di pesan memakai nomor urut dari daftar yang sama.
export async function getTrending(): Promise<Trending> {
  const cached = await kvGet<Trending>('trend:top')
  if (cached) return cached
  const [q, v] = await Promise.all([trendTop('q', 5), trendTop('v', 5)])
  const out = { q, v }
  await kvSet('trend:top', out, 600)
  return out
}

// ======================================================================
// Admin: tren 7 hari, pengguna teraktif, info pengguna
// ======================================================================

export type DayRow = { day: string; find: number; search: number; start: number; error: number; report: number }

export async function getTrend7(): Promise<DayRow[]> {
  const days = Array.from({ length: 7 }, (_, i) => dayKey(6 - i)) // lama -> baru
  const { data, error } = await db().from('bot_counters').select('day,name,value').in('day', days)
  fail(error, 'getTrend7')
  const rows: DayRow[] = days.map((day) => ({ day, find: 0, search: 0, start: 0, error: 0, report: 0 }))
  for (const r of (data ?? []) as any[]) {
    const row = rows.find((x) => x.day === r.day)
    if (row && r.name in row) (row as any)[r.name] = Number(r.value)
  }
  return rows
}

export type TopUser = { chatId: number; username: string; name: string; finds: number; searches: number }

export async function getTopUsers(limit = 5): Promise<TopUser[]> {
  const { data, error } = await db()
    .from('bot_users')
    .select('chat_id,username,first_name,finds,searches')
    .order('finds', { ascending: false })
    .limit(30)
  fail(error, 'getTopUsers')
  return ((data ?? []) as any[])
    .map((r) => ({
      chatId: Number(r.chat_id),
      username: String(r.username ?? ''),
      name: String(r.first_name ?? ''),
      finds: Number(r.finds ?? 0),
      searches: Number(r.searches ?? 0),
    }))
    .filter((u) => u.finds + u.searches > 0)
    .sort((a, b) => b.finds + b.searches - (a.finds + a.searches))
    .slice(0, limit)
}

export type UserInfo = {
  chatId: number
  username: string
  name: string
  firstSeen: string
  lastSeen: string
  finds: number
  searches: number
  favorites: number
  blocked: boolean
  sessionActive: boolean
}

export async function getUserInfo(chatId: number): Promise<UserInfo | null> {
  const { data, error } = await db().from('bot_users').select('*').eq('chat_id', chatId).maybeSingle()
  fail(error, 'getUserInfo')
  if (!data) return null

  const [favorites, blocked, sess] = await Promise.all([
    countRows('bot_favorites', (q) => q.eq('chat_id', chatId)).catch(() => 0),
    isBlocked(chatId).catch(() => false),
    db()
      .from('bot_sessions')
      .select('last_active')
      .eq('chat_id', chatId)
      .gt('last_active', iso(Date.now() - SESSION_TTL))
      .maybeSingle(),
  ])
  const d = data as any
  return {
    chatId,
    username: String(d.username ?? ''),
    name: String(d.first_name ?? ''),
    firstSeen: String(d.first_seen ?? d.last_seen),
    lastSeen: String(d.last_seen),
    finds: Number(d.finds ?? 0),
    searches: Number(d.searches ?? 0),
    favorites,
    blocked,
    sessionActive: !!sess.data,
  }
}

// ======================================================================
// Status link preset (hasil cek otomatis "masih hidup / sudah mati")
// ======================================================================

const linkKey = (url: string) => `alive:${sha(url).slice(0, 20)}`

export async function getLinkStatuses(urls: string[]): Promise<Record<string, boolean>> {
  if (urls.length === 0) return {}
  const { data, error } = await db()
    .from('bot_kv')
    .select('key,value')
    .in('key', urls.map(linkKey))
    .gt('expires_at', iso(Date.now()))
  fail(error, 'getLinkStatuses')
  const byKey = new Map<string, boolean>(((data ?? []) as any[]).map((r) => [String(r.key), r.value === true]))
  const out: Record<string, boolean> = {}
  for (const u of urls) {
    const v = byKey.get(linkKey(u))
    if (v !== undefined) out[u] = v
  }
  return out
}

// Hidup dicatat 6 jam, mati 24 jam.
export async function setLinkStatus(url: string, alive: boolean) {
  await kvSet(linkKey(url), alive, alive ? 6 * 3600 : 24 * 3600)
}

// ======================================================================
// Status preset Favorit (dipakai cron harian untuk mendeteksi PERUBAHAN status,
// terpisah dari cache cepat di atas yang kedaluwarsanya terlalu singkat untuk ini)
// ======================================================================

const favStatusKey = (url: string) => `favstatus:${sha(url).slice(0, 20)}`

export async function getFavoriteStatus(url: string): Promise<'alive' | 'dead' | null> {
  return kvGet<'alive' | 'dead'>(favStatusKey(url))
}

export async function setFavoriteStatus(url: string, state: 'alive' | 'dead') {
  await kvSet(favStatusKey(url), state, 35 * 24 * 3600) // 35 hari, lebih lama dari jeda cron
}

// Semua URL unik yang ada di Favorit siapa pun, beserta chat_id yang memfavoritkannya.
export async function allFavoriteUrls(): Promise<Map<string, number[]>> {
  const out = new Map<string, number[]>()
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await db().from('bot_favorites').select('url,chat_id').range(from, from + PAGE - 1)
    fail(error, 'allFavoriteUrls')
    const rows = (data ?? []) as { url: string; chat_id: number }[]
    for (const r of rows) {
      const list = out.get(r.url)
      if (list) list.push(Number(r.chat_id))
      else out.set(r.url, [Number(r.chat_id)])
    }
    if (rows.length < PAGE) break
  }
  return out
}

// ======================================================================
// Broadcast terjadwal / dengan foto & tombol
// ======================================================================

export type BroadcastPayload = { text: string; photo?: string; btnText?: string; btnUrl?: string }
export type BroadcastStatus = 'pending' | 'running' | 'done' | 'cancelled'
export type BroadcastRow = {
  id: string
  payload: BroadcastPayload
  key: string
  runAt: string
  status: BroadcastStatus
  createdBy: number
  sent: number
  failed: number
}

const toBroadcast = (r: any): BroadcastRow => ({
  id: String(r.id),
  payload: r.payload as BroadcastPayload,
  key: String(r.key),
  runAt: String(r.run_at),
  status: r.status as BroadcastStatus,
  createdBy: Number(r.created_by ?? 0),
  sent: Number(r.sent ?? 0),
  failed: Number(r.failed ?? 0),
})

export async function createBroadcast(
  payload: BroadcastPayload,
  runAt: number,
  createdBy: number,
  status: 'pending' | 'running'
): Promise<string> {
  const id = Math.random().toString(36).slice(2, 10)
  const { error } = await db()
    .from('bot_broadcasts')
    .insert({
      id,
      payload,
      key: `bc:${id}`,
      run_at: iso(runAt),
      status,
      created_by: createdBy,
      started_at: status === 'running' ? iso(Date.now()) : null,
    })
  fail(error, 'createBroadcast')
  return id
}

export async function getBroadcast(id: string): Promise<BroadcastRow | null> {
  const { data, error } = await db().from('bot_broadcasts').select('*').eq('id', id).maybeSingle()
  fail(error, 'getBroadcast')
  return data ? toBroadcast(data) : null
}

export async function updateBroadcast(id: string, patch: { status?: BroadcastStatus; sent?: number; failed?: number }) {
  const { error } = await db().from('bot_broadcasts').update(patch).eq('id', id)
  fail(error, 'updateBroadcast')
}

// Broadcast yang belum selesai (menunggu / sedang berjalan), urut waktu jalan.
export async function listBroadcasts(limit = 10): Promise<BroadcastRow[]> {
  const { data, error } = await db()
    .from('bot_broadcasts')
    .select('*')
    .in('status', ['pending', 'running'])
    .order('run_at', { ascending: true })
    .limit(limit)
  fail(error, 'listBroadcasts')
  return ((data ?? []) as any[]).map(toBroadcast)
}

// Yang sudah waktunya jalan, atau "running" yang macet (proses sebelumnya terputus).
export async function dueBroadcasts(): Promise<BroadcastRow[]> {
  const now = Date.now()
  const [pending, stale] = await Promise.all([
    db().from('bot_broadcasts').select('*').eq('status', 'pending').lte('run_at', iso(now)).order('run_at').limit(5),
    db().from('bot_broadcasts').select('*').eq('status', 'running').lt('started_at', iso(now - 180_000)).limit(5),
  ])
  fail(pending.error, 'dueBroadcasts')
  fail(stale.error, 'dueBroadcasts')
  return [...(pending.data ?? []), ...(stale.data ?? [])].map(toBroadcast)
}

// true kalau berhasil mengambil broadcast ini (hanya satu proses yang boleh menang).
export async function claimBroadcast(id: string): Promise<boolean> {
  const now = Date.now()
  const { data, error } = await db().rpc('bot_broadcast_claim', {
    p_id: id,
    p_now: iso(now),
    p_stale: iso(now - 180_000),
  })
  fail(error, 'claimBroadcast')
  return Array.isArray(data) ? data.length > 0 : !!data
}

export async function cancelBroadcast(id: string): Promise<boolean> {
  const { data, error } = await db()
    .from('bot_broadcasts')
    .update({ status: 'cancelled' })
    .eq('id', id)
    .eq('status', 'pending')
    .select('id')
  fail(error, 'cancelBroadcast')
  return (data ?? []).length > 0
}
