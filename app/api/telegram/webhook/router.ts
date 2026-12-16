// app/api/telegram/webhook/route.ts
import { NextResponse } from 'next/server'
import { findPresets, searchVideos, type BotPreset, type FindResult, type SearchItem } from '@/lib/zfinder-api'
import * as store from '@/lib/bot-store'
import {
  sendMessage,
  sendChatAction,
  answerCallbackQuery,
  escapeHtml,
  type TgUpdate,
} from '@/lib/telegram'

export const runtime = 'nodejs'
export const maxDuration = 60

const START_TEXT = `👋 <b>WELCOME TO ZFINDER</b>

Selamat datang di <b>ZFinder — Preset Finder!</b>

Platform pencarian preset Alight Motion yang memudahkan kamu menemukan berbagai preset dari video TikTok maupun Instagram. Cukup kirim link video atau cari berdasarkan judul lagu, dan biarkan ZFinder membantu menemukan preset yang kamu cari.

<b>HOW TO USE</b>

<blockquote><b>🔗 Cari melalui link video</b>
Kirim link video TikTok atau Instagram.
ZFinder akan memproses link dan mencari preset terkait.</blockquote>

<blockquote><b>🔎 Cari melalui judul lagu</b>
Masukkan judul lagu yang digunakan dalam video.
Temukan video dan preset yang sesuai dengan pencarianmu.</blockquote>

<b>SESSION INFORMATION</b>

<blockquote>🟢 <b>Status:</b> Sesi aktif
⏱️ <b>Batas sesi:</b> 30 menit tanpa aktivitas
⚙️ <b>Sistem:</b> Berhenti otomatis jika tidak digunakan.</blockquote>`

const BOT_HELP = `📖 <b>PANDUAN PENGGUNAAN ZFINDER</b>

Belum tahu cara menggunakan ZFinder? Ikuti panduan berikut agar pencarian preset menjadi lebih mudah!

🔗 <b>KIRIM LINK VIDEO</b>
Kirim atau tempel link video dari TikTok maupun Instagram. ZFinder akan membantu mencari preset yang tersedia dari video tersebut.

🔎 <b>CARI BERDASARKAN LAGU</b>
Masukkan judul lagu yang digunakan dalam video. Temukan video yang sesuai, lalu salin link untuk memulai pencarian preset.

⏹ <b>STOP SESSION</b>
Gunakan perintah Stop untuk menghentikan sesi pencarian. Jika ingin menggunakannya kembali, cukup tekan "/start".

⚙️ <b>INFORMASI TAMBAHAN</b>
<blockquote>🟢 Sesi aktif selama digunakan.
⏱️ Sesi berhenti otomatis setelah 30 menit tanpa aktivitas.
📌 Link preset hanya tersedia jika pembuat video mencantumkannya di deskripsi atau komentar.</blockquote>

━━━━━━━━━━━━━━━━━━

<b>TIPS:</b> Pastikan link video yang dikirim benar agar proses pencarian berjalan dengan lancar.`

const SEARCH_PROMPT = '🔎 Ketik judul lagu yang mau dicari:'

const INACTIVE_TEXT =
  '⏸ <b>Sesi tidak aktif</b>\nBot berhenti karena 30 menit tidak dipakai (atau belum dimulai).\n\nTekan <b>Start</b> untuk mulai lagi.'

// Tombol Start (dipakai saat sesi belum / tidak aktif)
const START_INLINE = {
  inline_keyboard: [[{ text: '▶️ Start', callback_data: 'session:start' }]],
}

// Menu tombol (2 x 2), menempel di pesan bot.
const MENU_INLINE = {
  inline_keyboard: [
    [
      { text: '🔗 Kirim Link', callback_data: 'menu:link' },
      { text: '🔎 Cari Lagu', callback_data: 'menu:search' },
    ],
    [
      { text: '❓ Bantuan', callback_data: 'menu:help' },
      { text: '⏹ Stop', callback_data: 'session:stop' },
    ],
  ],
}

// Tombol ikon versi lama (keyboard di bawah kolom ketik).
const LEGACY_ICONS = ['🔗', '🔎', '❓']

const MAX_PRESETS = 6
const PAGE_SIZE = 5 // jumlah hasil pencarian per halaman

// ID Telegram admin, pisahkan dengan koma. Contoh: TELEGRAM_ADMIN_IDS=123456789,987654321
// (ID bisa dilihat lewat perintah /myid di bot).
const ADMIN_IDS = new Set(
  (process.env.TELEGRAM_ADMIN_IDS || '')
    .split(',')
    .map((v) => Number(v.trim()))
    .filter((n) => Number.isFinite(n) && n > 0)
)

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

// Ulangi sekali kalau gagal karena gangguan sesaat (timeout / jaringan / 5xx / 429).
async function withRetry<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn()
  } catch (e) {
    const m = e instanceof Error ? e.message : ''
    if (!/timeout|timed out|fetch failed|network|econn|etimedout|abort|\b5\d\d\b|\b429\b/i.test(m)) throw e
    await sleep(400)
    return fn()
  }
}

// Pesan error untuk pengguna: detail teknis (Supabase, dll) hanya dilihat admin.
function userFacingError(e: unknown, chatId: number): string {
  const msg = e instanceof Error ? e.message : 'Terjadi kesalahan sistem'
  if (ADMIN_IDS.has(chatId)) return msg
  return /\[bot-store\]|supabase|schema cache|postgrest|jwt/i.test(msg)
    ? 'Terjadi gangguan sementara. Coba lagi beberapa saat lagi.'
    : msg
}

async function handleError(chatId: number, e: unknown) {
  console.error('[webhook]', e)
  await store.incr('error').catch(() => undefined)
  await sendMessage(chatId, `❌ ${escapeHtml(userFacingError(e, chatId))}`).catch(() => undefined)
}

// ---------- sesi ----------
//
// Sesi disimpan di Supabase (lewat lib/bot-store), jadi terbaca di semua instance
// serverless dan bisa dipakai cron (/api/cron/sessions) untuk mengirim pesan
// "Sesi berakhir". Sesi aktif sejak user menekan Start (atau /start) dan dianggap
// berhenti kalau tidak ada aktivitas selama 30 menit (store.SESSION_TTL).

async function startSession(chatId: number) {
  await store.sessionStart(chatId) // sekaligus menghapus tanda "sudah diberi tahu"
  await store.incr('start').catch(() => undefined)
}

async function stopSession(chatId: number) {
  await store.sessionStop(chatId) // sekaligus menandai "sudah diberi tahu"
}

// Mengembalikan true kalau sesi aktif, sekaligus memperpanjang masa aktifnya.
async function touchSession(chatId: number): Promise<boolean> {
  return store.sessionTouch(chatId)
}

// Bot "mati": hanya memberi tahu satu kali, setelah itu diam sampai Start ditekan.
async function notifyInactive(chatId: number) {
  if (await store.wasNotified(chatId)) return
  await store.markNotified(chatId)
  await sendMessage(chatId, INACTIVE_TEXT, { reply_markup: START_INLINE })
}

// ---------- blokir & mode perawatan ----------

const MAINT_TEXT = '🛠 <b>Bot sedang dalam perawatan.</b>\nCoba lagi beberapa saat lagi.'

// false kalau pengguna diblokir atau bot sedang perawatan. Admin selalu lolos.
async function allowed(chatId: number, notify = true): Promise<boolean> {
  if (ADMIN_IDS.has(chatId)) return true
  const [blocked, maint] = await Promise.all([store.isBlocked(chatId), store.isMaintenance()])
  if (blocked) return false
  if (maint) {
    if (notify && (await store.shouldNotifyMaint(chatId))) {
      await sendMessage(chatId, MAINT_TEXT).catch(() => undefined)
    }
    return false
  }
  return true
}

// ---------- helpers ----------

const handle = (name?: string) => `@${String(name ?? '').trim().replace(/^@+/, '')}`

const fmtNum = (v: unknown): string => {
  const n = Number(v)
  return !v || isNaN(n) || n === 0 ? '-' : n.toLocaleString('id-ID')
}

// escapeHtml bawaan tidak meng-escape tanda kutip, padahal dipakai di atribut href.
const escapeAttr = (s: string) => escapeHtml(s).replace(/"/g, '&quot;')

function apiBase(req: Request): string {
  const env = process.env.NEXT_PUBLIC_APP_URL
  return (env || new URL(req.url).origin).replace(/\/$/, '')
}

// Telegram bisa mengirim ulang update yang sama kalau balasan lambat; abaikan duplikat.
const seen = new Map<number, number>()
function isDuplicate(id: number): boolean {
  const now = Date.now()
  for (const [k, t] of seen) if (now - t > 10 * 60_000) seen.delete(k)
  if (seen.has(id)) return true
  seen.set(id, now)
  return false
}

// ---------- webhook ----------

export async function POST(req: Request) {
  const secret = req.headers.get('x-telegram-bot-api-secret-token') || ''
  if (!process.env.TELEGRAM_WEBHOOK_SECRET || secret !== process.env.TELEGRAM_WEBHOOK_SECRET) {
    return new NextResponse('Unauthorized', { status: 401 })
  }

  let update: TgUpdate
  try {
    update = (await req.json()) as TgUpdate
  } catch {
    return NextResponse.json({ ok: true })
  }

  if (isDuplicate(update.update_id)) return NextResponse.json({ ok: true })

  const base = apiBase(req)

  // Tombol ditekan
  const cb = update.callback_query
  if (cb) {
    const cbChatId = cb.message?.chat.id
    const ack = answerCallbackQuery(cb.id).catch(() => undefined)
    if (cbChatId !== undefined) {
      const cbMessageId = (cb.message as unknown as { message_id?: number } | undefined)?.message_id
      try {
        const [, ok] = await Promise.all([cbChatId > 0 ? store.touchUser(cbChatId) : undefined, allowed(cbChatId)])
        if (ok) await handleCallback(cbChatId, cb.data, cbMessageId)
      } catch (e) {
        await handleError(cbChatId, e)
      }
    }
    await ack
    return NextResponse.json({ ok: true })
  }

  const msg = update.message
  const text = msg?.text?.trim()
  if (!msg || !text) return NextResponse.json({ ok: true })

  const chatId = msg.chat.id
  const isPrivate = msg.chat.type === 'private'

  // Diproses sebelum respons dikirim: di serverless, proses yang dibiarkan jalan
  // setelah respons bisa dimatikan di tengah jalan.
  try {
    const [, ok] = await Promise.all([
      isPrivate ? store.touchUser(chatId).catch(() => undefined) : undefined,
      allowed(chatId, isPrivate),
    ])
    if (ok) {
      await handleMessage(base, chatId, text, isPrivate, msg.reply_to_message?.text)
    }
  } catch (e) {
    await handleError(chatId, e)
  }

  return NextResponse.json({ ok: true })
}

async function handleCallback(chatId: number, data?: string, messageId?: number) {
  if (data === 'noop') return

  if (data === 'session:start') {
    await startSession(chatId)
    await sendMessage(chatId, START_TEXT, { reply_markup: MENU_INLINE })
    return
  }

  if (data === 'session:stop') {
    await stopSession(chatId)
    await sendMessage(chatId, '⏹ <b>Sesi dihentikan.</b>\nTekan <b>Start</b> kalau mau memakai bot lagi.', {
      reply_markup: START_INLINE,
    })
    return
  }

  // Konfirmasi broadcast: khusus admin, tidak terikat sesi
  if (data === 'bc:yes' || data === 'bc:no') {
    if (!ADMIN_IDS.has(chatId)) return
    await handleBroadcastDecision(chatId, data === 'bc:yes')
    return
  }

  // Tombol panel admin: khusus admin, tidak terikat sesi
  if (data?.startsWith('adm:')) {
    if (!ADMIN_IDS.has(chatId)) return
    await handleAdminAction(chatId, messageId, data.slice(4))
    return
  }

  // Tombol lain: hanya jalan kalau sesi masih aktif
  if (!(await touchSession(chatId))) {
    await notifyInactive(chatId)
    return
  }

  if (data?.startsWith('page:')) {
    await handleSearchPage(chatId, messageId, Number(data.slice(5)))
    return
  }

  if (data?.startsWith('rp:')) {
    await handleReport(chatId, messageId, data.slice(3))
    return
  }

  await handleMenuAction(chatId, data)
}

async function handleMenuAction(chatId: number, data?: string) {
  if (data === 'menu:link') {
    await sendMessage(chatId, '🔗 Tempel link video TikTok / Instagram di sini.')
  } else if (data === 'menu:search') {
    await sendMessage(chatId, SEARCH_PROMPT, {
      reply_markup: { force_reply: true, input_field_placeholder: 'Judul lagu…' },
    })
  } else if (data === 'menu:help') {
    await sendMessage(chatId, BOT_HELP, { reply_markup: MENU_INLINE })
  }
}

async function handleMessage(
  base: string,
  chatId: number,
  text: string,
  isPrivate: boolean,
  replyText?: string
) {
  const [first, ...rest] = text.split(/\s+/)
  const cmd = first.startsWith('/') ? first.split('@')[0].toLowerCase() : ''
  const arg = rest.join(' ').trim()
  const url = text.match(/https?:\/\/\S+/i)?.[0]

  // Keyboard ikon versi lama: hapus keyboardnya dan arahkan ke menu baru.
  if (LEGACY_ICONS.includes(text)) {
    await sendMessage(chatId, 'Menu sudah diperbarui. Ketik /start untuk membukanya.', {
      reply_markup: { remove_keyboard: true },
    })
    return
  }

  // /myid: untuk mengetahui ID Telegram (dipakai mengisi TELEGRAM_ADMIN_IDS)
  if (isPrivate && cmd === '/myid') {
    await sendMessage(chatId, `🆔 ID Telegram kamu: <code>${chatId}</code>`)
    return
  }

  // Admin membalas pertanyaan "Ketik isi pengumuman..." -> tampilkan preview
  if (isPrivate && ADMIN_IDS.has(chatId) && !cmd && replyText?.startsWith(BROADCAST_PROMPT)) {
    await previewBroadcast(chatId, text)
    return
  }

  // Admin membalas prompt "Ketik ID ..." dari tombol Blokir / Buka Blokir
  if (isPrivate && ADMIN_IDS.has(chatId) && !cmd && replyText?.startsWith(BLOCK_PROMPT)) {
    await setBlocked(chatId, text, true)
    return
  }
  if (isPrivate && ADMIN_IDS.has(chatId) && !cmd && replyText?.startsWith(UNBLOCK_PROMPT)) {
    await setBlocked(chatId, text, false)
    return
  }

  // Perintah admin: hanya untuk ID di TELEGRAM_ADMIN_IDS, tidak terikat sesi
  if (isPrivate && ADMIN_IDS.has(chatId) && ['/admin', '/stats', '/broadcast', '/reports', '/block', '/unblock', '/maint'].includes(cmd)) {
    await handleAdmin(chatId, cmd, text)
    return
  }

  // /start (dan /menu) selalu diizinkan: memulai / memperbarui sesi
  if (cmd === '/start' || cmd === '/menu') {
    await startSession(chatId)
    await sendMessage(chatId, START_TEXT, { reply_markup: MENU_INLINE })
    return
  }

  // Gerbang sesi: selain Start, semua diabaikan kalau sesi tidak aktif.
  if (!(await touchSession(chatId))) {
    // di grup, pesan biasa tidak perlu dijawab
    if (!isPrivate && !cmd) return
    await notifyInactive(chatId)
    return
  }

  if (cmd === '/stop') {
    await stopSession(chatId)
    await sendMessage(chatId, '⏹ <b>Sesi dihentikan.</b>\nTekan <b>Start</b> kalau mau memakai bot lagi.', {
      reply_markup: START_INLINE,
    })
    return
  }

  // Jawaban untuk pertanyaan "Ketik judul lagu..." → langsung dicari
  if (replyText?.startsWith(SEARCH_PROMPT) && !cmd && !url) {
    await doSearch(base, chatId, text)
    return
  }

  if (cmd === '/help') {
    await sendMessage(chatId, BOT_HELP, { reply_markup: MENU_INLINE })
    return
  }

  if (cmd === '/find') {
    if (!url) {
      await sendMessage(chatId, '⚠️ Format: <code>/find https://www.tiktok.com/...</code>')
      return
    }
    await doFind(base, chatId, url)
    return
  }

  if (cmd === '/search') {
    if (!arg) {
      await sendMessage(chatId, '⚠️ Format: <code>/search judul lagu</code>')
      return
    }
    await doSearch(base, chatId, arg)
    return
  }

  // Pesan biasa: di chat pribadi, link video langsung diproses. Di grup diabaikan.
  if (!cmd) {
    if (!isPrivate) return
    if (url) {
      await doFind(base, chatId, url)
    } else {
      await sendMessage(chatId, '🔗 Kirim link video TikTok / Instagram, atau tekan tombol di bawah.', {
        reply_markup: MENU_INLINE,
      })
    }
    return
  }

  if (isPrivate) await sendMessage(chatId, `❓ Command tidak dikenal.\n\n${BOT_HELP}`, { reply_markup: MENU_INLINE })
}

// ---------- tampilkan video ----------

// Panggil Telegram Bot API langsung (untuk sendVideo / sendPhoto).
// Token memakai env TELEGRAM_BOT_TOKEN — samakan dengan yang dipakai lib/telegram.
async function tgCall(method: string, payload: Record<string, unknown>): Promise<boolean> {
  const token = process.env.TELEGRAM_BOT_TOKEN
  if (!token) return false
  try {
    const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    })
    const json = (await res.json().catch(() => null)) as { ok?: boolean } | null
    return !!json?.ok
  } catch {
    return false
  }
}

// Cadangan kalau Telegram gagal mengambil URL video sendiri (mis. butuh Referer):
// unduh videonya di server, lalu unggah ke Telegram sebagai file (maks ~50 MB).
async function tgUploadVideo(
  chatId: number,
  mediaUrl: string,
  caption: string,
  reply_markup: Record<string, unknown>
): Promise<boolean> {
  const token = process.env.TELEGRAM_BOT_TOKEN
  if (!token) return false
  const LIMIT = 49_000_000
  try {
    const dl = await fetch(mediaUrl, {
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
        Referer: 'https://am.izzxd.my.id/',
      },
      signal: AbortSignal.timeout(12_000),
    })
    if (!dl.ok) return false
    if ((dl.headers.get('content-type') || '').includes('text/html')) return false
    if (Number(dl.headers.get('content-length') || 0) > LIMIT) return false

    const buf = await dl.arrayBuffer()
    if (buf.byteLength < 1000 || buf.byteLength > LIMIT) return false

    const form = new FormData()
    form.append('chat_id', String(chatId))
    form.append('caption', caption)
    form.append('parse_mode', 'HTML')
    form.append('supports_streaming', 'true')
    form.append('reply_markup', JSON.stringify(reply_markup))
    form.append('video', new Blob([buf], { type: 'video/mp4' }), 'video.mp4')

    const res = await fetch(`https://api.telegram.org/bot${token}/sendVideo`, {
      method: 'POST',
      body: form,
      signal: AbortSignal.timeout(12_000),
    })
    const json = (await res.json().catch(() => null)) as { ok?: boolean } | null
    return !!json?.ok
  } catch {
    return false
  }
}

// Ambil string URL pertama yang valid dari beberapa kemungkinan nama field.
function pickUrl(obj: Record<string, unknown>, keys: string[]): string | undefined {
  for (const k of keys) {
    const v = obj[k]
    if (typeof v === 'string' && /^https?:\/\//i.test(v)) return v
  }
  return undefined
}

// Kirim info video. Urutan usaha: video langsung -> foto cover -> teks biasa.
// Selalu ada tombol "Buka video" ke link aslinya sebagai cadangan.
async function sendVideoInfo(
  chatId: number,
  caption: string,
  videoUrl: string,
  video: Record<string, unknown>
) {
  const reply_markup = { inline_keyboard: [[{ text: '▶️ Buka video', url: videoUrl }]] }

  const mediaUrl = pickUrl(video, ['videoUrl', 'playUrl', 'play', 'downloadUrl', 'video_url', 'mp4', 'nowm'])
  const coverUrl = pickUrl(video, ['cover', 'coverUrl', 'thumbnail', 'thumb', 'image', 'originCover'])

  if (mediaUrl) {
    const ok = await tgCall('sendVideo', {
      chat_id: chatId,
      video: mediaUrl,
      caption,
      parse_mode: 'HTML',
      supports_streaming: true,
      reply_markup,
    })
    if (ok) return
    if (await tgUploadVideo(chatId, mediaUrl, caption, reply_markup)) return
  }

  if (coverUrl) {
    const ok = await tgCall('sendPhoto', {
      chat_id: chatId,
      photo: coverUrl,
      caption,
      parse_mode: 'HTML',
      reply_markup,
    })
    if (ok) return
  }

  await sendMessage(chatId, caption, { reply_markup })
}

// ---------- /find ----------

// Tipe hasil findPresets (dipakai supaya hasil cache bertipe sama).
type Found = Awaited<ReturnType<typeof findPresets>>

// Kunci per pengguna+link: mencegah hasil ganda kalau link dikirim berulang kali
// atau Telegram mengirim ulang update yang sama saat proses masih berjalan.
async function doFind(base: string, chatId: number, videoUrl: string) {
  const key = `find:${chatId}:${store.normalizeUrl(videoUrl)}`.slice(0, 200)
  const got = await store.tryLock(key, 60).catch(() => true) // kalau DB bermasalah, tetap lanjut
  if (!got) {
    await sendMessage(chatId, '⏳ Link ini sedang diproses, tunggu sebentar ya.')
    return
  }
  try {
    await runFind(base, chatId, videoUrl)
  } finally {
    await store.unlock(key).catch(() => undefined)
  }
}

async function runFind(base: string, chatId: number, videoUrl: string) {
  // Hal yang tidak saling bergantung dijalankan bersamaan, bukan satu per satu.
  const [, , cached] = await Promise.all([
    sendChatAction(chatId, 'typing').catch(() => undefined),
    store.incr('find').catch(() => undefined),
    store.getFindCache(videoUrl).catch(() => null),
  ])

  // Pakai cache dulu supaya link yang sama tidak diambil ulang dari API.
  let found = cached as unknown as Found | null
  let bg: Promise<unknown>
  if (found) {
    bg = store.incr('cache_hit').catch(() => undefined)
  } else {
    found = await withRetry(() => findPresets(base, videoUrl))
    bg = store.setFindCache(videoUrl, found as unknown as FindResult).catch(() => undefined)
  }
  const { video, presets: all } = found

  // Preset yang sudah banyak dilaporkan mati disembunyikan.
  const counts = await store
    .reportCounts(all.map((p) => p.url))
    .catch(() => ({}) as Record<string, number>)
  const presets = all.filter((p) => (counts[p.url] ?? 0) < store.REPORT_HIDE)
  const shown = presets.slice(0, MAX_PRESETS)

  // Siapkan referensi tombol "Laporkan" selagi video dikirim, supaya preset
  // bisa langsung terkirim begitu video selesai (tanpa menunggu database lagi).
  const refs = Promise.all(
    shown.map((p) => store.saveRef({ url: p.url, videoUrl, author: p.author || video.author }))
  )
  refs.catch(() => undefined)
  const statsDone = store.incr(presets.length === 0 ? 'find_empty' : 'find_ok').catch(() => undefined)

  const lines = [
    `🎬 <b>${escapeHtml(handle(video.author))}</b>`,
    `👁 ${fmtNum(video.views)} · ❤️ ${fmtNum(video.likes)} · 💬 ${fmtNum(video.comments)}`,
  ]
  if (video.musicTitle) lines.push(`🎵 ${escapeHtml(video.musicTitle)}`)
  await sendVideoInfo(chatId, lines.join('\n'), videoUrl, video as unknown as Record<string, unknown>)

  if (presets.length === 0) {
    await sendMessage(
      chatId,
      all.length > 0
        ? '⚠️ Semua preset untuk video ini sudah dilaporkan mati oleh pengguna lain.'
        : '❌ Preset tidak ditemukan untuk video ini.\n<i>Preset hanya bisa ditemukan kalau pembuat video mencantumkan link-nya di deskripsi atau komentar.</i>'
    )
    await Promise.all([bg, statsDone])
    return
  }

  const refIds = await refs
  let failed = 0
  for (let i = 0; i < shown.length; i++) {
    try {
      await sendPreset(chatId, shown[i], i + 1, presets.length, video.author, videoUrl, counts[shown[i].url] ?? 0, refIds[i])
    } catch (e) {
      failed++
      console.error('[webhook] gagal kirim preset', i + 1, e)
    }
  }
  if (failed > 0) {
    await sendMessage(chatId, `⚠️ ${failed} preset gagal terkirim. Kirim ulang link videonya untuk mencoba lagi.`).catch(() => undefined)
  }
  if (presets.length > shown.length) {
    await sendMessage(chatId, `… dan ${presets.length - shown.length} preset lainnya. Buka lewat website ZFinder untuk melihat semuanya.`)
  }
  await Promise.all([bg, statsDone])
}

type Btn = Record<string, unknown>

// Keyboard di bawah tiap preset: Buka, Salin, dan Laporkan (atau "Sudah dilaporkan").
function presetKeyboard(url: string, report: { refId: string } | 'done') {
  const row: Btn[] = [{ text: 'Buka preset', url }]
  if (url.length <= 256) row.push({ text: 'Salin', copy_text: { text: url } })
  const reportBtn: Btn =
    report === 'done'
      ? { text: '✅ Sudah dilaporkan', callback_data: 'noop' }
      : { text: '🚩 Laporkan', callback_data: `rp:${report.refId}` }
  return { inline_keyboard: [row, [reportBtn]] }
}

async function sendPreset(
  chatId: number,
  p: BotPreset,
  n: number,
  total: number,
  videoAuthor: string,
  videoUrl: string,
  reports = 0,
  refId?: string
) {
  const badges = [p.size, p.source === 'Dari pemilik video' ? p.source : undefined].filter(Boolean)
  const who = handle(p.author || videoAuthor) + (p.source === 'Dari komentar' ? ' · Dari komentar' : '')

  const body = [
    `<b>Preset ${n}/${total}</b>${badges.length ? '  ·  ' + escapeHtml(badges.join(' · ')) : ''}`,
    escapeHtml(who),
    `<code>${escapeHtml(p.url)}</code>`,
    ...(reports >= store.REPORT_WARN
      ? [`⚠️ <i>Dilaporkan mati ${reports} kali, mungkin sudah tidak bisa dipakai.</i>`]
      : []),
  ].join('\n')

  const id = refId ?? (await store.saveRef({ url: p.url, videoUrl, author: p.author || videoAuthor }))
  await sendMessage(chatId, body, { reply_markup: presetKeyboard(p.url, { refId: id }) })
}

// ---------- /search ----------

function renderSearchPage(query: string, items: SearchItem[], page: number) {
  const pages = Math.max(1, Math.ceil(items.length / PAGE_SIZE))
  const cur = Math.min(Math.max(Number.isFinite(page) ? page : 0, 0), pages - 1)
  const start = cur * PAGE_SIZE

  const lines = items.slice(start, start + PAGE_SIZE).map((it, i) => {
    const title = escapeHtml(it.title.slice(0, 80))
    return `${start + i + 1}. <a href="${escapeAttr(it.url)}">${title}</a>\n   ${escapeHtml(handle(it.author))} · ${escapeHtml(it.platform)}`
  })

  const text =
    `<b>🔍 Hasil: ${escapeHtml(query)}</b> (${items.length})${pages > 1 ? ` · Hal ${cur + 1}/${pages}` : ''}\n\n` +
    `${lines.join('\n\n')}\n\n` +
    '<i>Salin link video yang kamu mau, lalu kirim ke sini untuk mengambil preset-nya.</i>'

  const nav: Btn[] = []
  if (cur > 0) nav.push({ text: '⬅️ Prev', callback_data: `page:${cur - 1}` })
  if (pages > 1) nav.push({ text: `${cur + 1}/${pages}`, callback_data: 'noop' })
  if (cur < pages - 1) nav.push({ text: 'Next ➡️', callback_data: `page:${cur + 1}` })

  return { text, markup: { inline_keyboard: [...(nav.length ? [nav] : []), ...MENU_INLINE.inline_keyboard] } }
}

async function doSearch(base: string, chatId: number, query: string) {
  const key = `search:${chatId}:${query.trim().toLowerCase()}`.slice(0, 200)
  const got = await store.tryLock(key, 30).catch(() => true)
  if (!got) return // permintaan yang sama sedang diproses; jangan kirim hasil ganda
  try {
    await runSearch(base, chatId, query)
  } finally {
    await store.unlock(key).catch(() => undefined)
  }
}

async function runSearch(base: string, chatId: number, query: string) {
  const [, , cached] = await Promise.all([
    sendChatAction(chatId, 'typing').catch(() => undefined),
    store.incr('search').catch(() => undefined),
    store.getQueryCache(query).catch(() => null),
  ])

  // Pakai cache dulu (15 menit) supaya pencarian yang sama tidak diulang ke API.
  let items: SearchItem[] | null = cached
  let bg: Promise<unknown>
  if (items) {
    bg = store.incr('cache_hit').catch(() => undefined)
  } else {
    items = await withRetry(() => searchVideos(base, query))
    bg = items.length > 0 ? store.setQueryCache(query, items).catch(() => undefined) : Promise.resolve()
  }

  if (items.length === 0) {
    await sendMessage(chatId, `🔍 Tidak ada hasil untuk "<b>${escapeHtml(query)}</b>".`, {
      reply_markup: MENU_INLINE,
    })
    await bg
    return
  }

  // Simpan hasil (untuk tombol Prev/Next) sambil mengirim halaman pertama.
  const view = renderSearchPage(query, items, 0)
  await Promise.all([
    store.saveSearch(chatId, query, items),
    sendMessage(chatId, view.text, { reply_markup: view.markup }),
    bg,
  ])
}

// Tombol Prev / Next: ubah isi pesan yang sama, tanpa mengirim pesan baru.
async function handleSearchPage(chatId: number, messageId: number | undefined, page: number) {
  const cached = await store.getSearch(chatId)
  if (!cached || messageId === undefined) {
    await sendMessage(chatId, '⌛ Hasil pencarian sudah kedaluwarsa. Cari lagi lewat tombol Search.', {
      reply_markup: MENU_INLINE,
    })
    return
  }

  const view = renderSearchPage(cached.query, cached.items, page)
  await tgCall('editMessageText', {
    chat_id: chatId,
    message_id: messageId,
    text: view.text,
    parse_mode: 'HTML',
    link_preview_options: { is_disabled: true },
    reply_markup: view.markup,
  })
}

// ---------- laporan preset mati ----------

async function handleReport(chatId: number, messageId: number | undefined, refId: string) {
  const r = await store.addReport(refId, chatId)
  if (!r) {
    await sendMessage(
      chatId,
      '⚠️ Laporan tidak bisa diproses karena pesan ini sudah terlalu lama. Kirim ulang link videonya, lalu laporkan lagi.'
    )
    return
  }

  if (r.added) {
    await store.incr('report').catch(() => undefined)
    // Kabari admin langsung
    for (const adminId of ADMIN_IDS) {
      await sendMessage(
        adminId,
        `🚩 <b>Laporan preset mati</b> (${r.count} laporan)\n<code>${escapeHtml(r.url)}</code>\n🎬 ${escapeHtml(r.videoUrl)}`
      ).catch(() => undefined)
    }
  }

  // Ganti tombol jadi "Sudah dilaporkan"; kalau gagal, kirim ucapan terima kasih biasa.
  const edited =
    messageId !== undefined &&
    (await tgCall('editMessageReplyMarkup', {
      chat_id: chatId,
      message_id: messageId,
      reply_markup: presetKeyboard(r.url, 'done'),
    }))
  if (!edited) await sendMessage(chatId, '🚩 Terima kasih, laporan sudah diterima.')
}

// ---------- menu admin ----------

const BROADCAST_PROMPT = '📢 Ketik isi pengumuman yang mau dikirim ke semua pengguna:'

const BLOCK_PROMPT = '🚫 Ketik ID Telegram pengguna yang mau diblokir:'
const UNBLOCK_PROMPT = '✅ Ketik ID Telegram pengguna yang mau dibuka blokirnya:'

async function adminText(): Promise<string> {
  const maint = await store.isMaintenance().catch(() => false)
  return (
    '<b>🛠 Panel Admin</b>\n' +
    `Mode perawatan: <b>${maint ? 'AKTIF 🔴' : 'mati 🟢'}</b>\n\n` +
    'Pilih menu di bawah.\n' +
    '<i>Jalan pintas: /block ID · /unblock ID · /maint on|off</i>'
  )
}

// Satu tabel tombol untuk semua fitur admin
async function adminPanel(extra: Record<string, unknown>[][] = []) {
  const maint = await store.isMaintenance().catch(() => false)
  return {
    inline_keyboard: [
      ...extra,
      [
        { text: '📊 Stats', callback_data: 'adm:stats' },
        { text: '🚩 Reports', callback_data: 'adm:reports' },
      ],
      [{ text: '📢 Broadcast', callback_data: 'adm:broadcast' }],
      [
        { text: '🚫 Blokir', callback_data: 'adm:block' },
        { text: '✅ Buka Blokir', callback_data: 'adm:unblock' },
      ],
      [
        {
          text: maint ? '🔴 Perawatan: AKTIF (ketuk untuk matikan)' : '🟢 Perawatan: mati (ketuk untuk aktifkan)',
          callback_data: 'adm:maint',
        },
      ],
    ],
  }
}

const nowWIB = () => new Date(Date.now() + 7 * 3600_000).toISOString().slice(11, 19) + ' WIB'

async function buildStats(): Promise<string> {
  const st = await store.getStats()
  const block = (o: Record<string, number>) =>
    [
      `🔗 Cari preset: <b>${o.find}</b> (ketemu ${o.find_ok} · kosong ${o.find_empty})`,
      `🔎 Pencarian: <b>${o.search}</b>`,
      `▶️ Start: <b>${o.start}</b>`,
      `🚩 Laporan: <b>${o.report}</b>`,
      `❌ Error: <b>${o.error}</b>`,
    ].join('\n')

  return (
    `<b>📊 Statistik ZFinder Bot</b>\n\n` +
    `👥 Pengguna: <b>${st.users}</b> · aktif 24 jam: <b>${st.active24h}</b> · sesi aktif sekarang: <b>${st.live}</b> · diblokir: <b>${st.blocked}</b>\n\n` +
    `<b>Hari ini (${st.day})</b>\n${block(st.today)}\n\n` +
    `<b>Total</b>\n${block(st.total)}\n\n` +
    `🕒 ${nowWIB()}` +
    (store.PERSISTENT
      ? ''
      : '\n<i>⚠️ Supabase belum dikonfigurasi (SUPABASE_URL dan SUPABASE_SERVICE_ROLE_KEY).</i>')
  )
}

async function buildReports(): Promise<string> {
  const { total, items } = await store.listReports(10)
  if (items.length === 0) return `✅ Belum ada laporan preset.\n\n🕒 ${nowWIB()}`
  const lines = items.map(
    (r, i) =>
      `${i + 1}. <code>${escapeHtml(r.url)}</code>\n   🚩 ${r.count} laporan · <a href="${escapeAttr(r.videoUrl)}">video</a>`
  )
  return `<b>🚩 Preset yang dilaporkan</b> (${total})\n\n${lines.join('\n\n')}\n\n<i>Tombol 🗑 di bawah menghapus laporan supaya preset muncul lagi.</i>\n🕒 ${nowWIB()}`
}

// Ubah isi panel di pesan yang sama; kalau gagal, kirim sebagai pesan baru.
async function showAdmin(
  chatId: number,
  messageId: number | undefined,
  text: string,
  extra: Record<string, unknown>[][] = []
) {
  const edited =
    messageId !== undefined &&
    (await tgCall('editMessageText', {
      chat_id: chatId,
      message_id: messageId,
      text,
      parse_mode: 'HTML',
      link_preview_options: { is_disabled: true },
      reply_markup: await adminPanel(extra),
    }))
  if (!edited) await sendMessage(chatId, text, { reply_markup: await adminPanel(extra) })
}

async function handleAdminAction(chatId: number, messageId: number | undefined, action: string) {
  if (action === 'menu') return showAdmin(chatId, messageId, await adminText())
  if (action === 'stats') return showAdmin(chatId, messageId, await buildStats())
  if (action === 'reports') return showReports(chatId, messageId)
  if (action.startsWith('rdel:')) {
    await store.deleteReport(action.slice(5))
    return showReports(chatId, messageId)
  }
  if (action === 'rclr') {
    await showAdmin(chatId, messageId, '⚠️ Hapus <b>semua</b> laporan preset? Preset yang tersembunyi akan muncul lagi.', [
      [
        { text: '✅ Ya, hapus semua', callback_data: 'adm:rclr_yes' },
        { text: '❌ Batal', callback_data: 'adm:reports' },
      ],
    ])
    return
  }
  if (action === 'rclr_yes') {
    await store.clearReports()
    return showReports(chatId, messageId)
  }
  if (action === 'broadcast') {
    await sendMessage(chatId, BROADCAST_PROMPT, {
      reply_markup: { force_reply: true, input_field_placeholder: 'Isi pengumuman…' },
    })
    return
  }
  if (action === 'block') {
    await sendMessage(chatId, `${BLOCK_PROMPT}\n<i>ID bisa dilihat pengguna lewat perintah /myid.</i>`, {
      reply_markup: { force_reply: true, input_field_placeholder: 'ID Telegram…' },
    })
    return
  }
  if (action === 'unblock') {
    const list = await store.listBlocked().catch(() => [] as number[])
    const info = list.length
      ? `\n\nSedang diblokir:\n${list.slice(0, 30).map((id) => `<code>${id}</code>`).join('\n')}`
      : '\n\n<i>Belum ada pengguna yang diblokir.</i>'
    await sendMessage(chatId, UNBLOCK_PROMPT + info, {
      reply_markup: { force_reply: true, input_field_placeholder: 'ID Telegram…' },
    })
    return
  }
  if (action === 'maint') {
    const on = !(await store.isMaintenance())
    await store.setMaintenance(on)
    return showAdmin(chatId, messageId, await adminText())
  }
}

// Daftar laporan + tombol hapus per item (maks. 10) dan hapus semua.
async function showReports(chatId: number, messageId: number | undefined) {
  const { items } = await store.listReports(10)
  const extra: Record<string, unknown>[][] = []
  for (let i = 0; i < items.length; i += 5) {
    extra.push(items.slice(i, i + 5).map((r, j) => ({ text: `🗑 ${i + j + 1}`, callback_data: `adm:rdel:${r.id}` })))
  }
  if (items.length > 0) extra.push([{ text: '🗑 Hapus semua laporan', callback_data: 'adm:rclr' }])
  await showAdmin(chatId, messageId, await buildReports(), extra)
}

// Blokir / buka blokir satu pengguna (dari tombol panel maupun perintah teks).
async function setBlocked(chatId: number, raw: string, block: boolean) {
  const id = Number(raw.trim())
  if (!Number.isInteger(id) || id <= 0) {
    await sendMessage(chatId, '⚠️ ID tidak valid. Kirim angka ID Telegram saja, contoh: <code>123456789</code>', {
      reply_markup: await adminPanel(),
    })
    return
  }
  if (block && ADMIN_IDS.has(id)) {
    await sendMessage(chatId, '⚠️ Admin tidak bisa diblokir.', { reply_markup: await adminPanel() })
    return
  }
  if (block) {
    await store.blockUser(id)
    await store.sessionStop(id) // hentikan sesinya tanpa mengirim pesan
    await sendMessage(chatId, `⛔ Pengguna <code>${id}</code> diblokir.`, { reply_markup: await adminPanel() })
  } else {
    await store.unblockUser(id)
    await sendMessage(chatId, `✅ Blokir pengguna <code>${id}</code> dibuka.`, { reply_markup: await adminPanel() })
  }
}

// Perintah teks tetap bisa dipakai sebagai jalan pintas.
async function handleAdmin(chatId: number, cmd: string, text: string) {
  if (cmd === '/admin') {
    await sendMessage(chatId, await adminText(), { reply_markup: await adminPanel() })
    return
  }
  if (cmd === '/stats') {
    await sendMessage(chatId, await buildStats(), { reply_markup: await adminPanel() })
    return
  }
  if (cmd === '/reports') {
    await showReports(chatId, undefined)
    return
  }
  if (cmd === '/block' || cmd === '/unblock') {
    await setBlocked(chatId, text.replace(/^\S+\s*/, ''), cmd === '/block')
    return
  }
  if (cmd === '/maint') {
    const mode = text.replace(/^\S+\s*/, '').trim().toLowerCase()
    if (mode !== 'on' && mode !== 'off') {
      const now = (await store.isMaintenance()) ? 'AKTIF' : 'mati'
      await sendMessage(chatId, `🛠 Mode perawatan: <b>${now}</b>\nPakai <code>/maint on</code> atau <code>/maint off</code>.`)
      return
    }
    await store.setMaintenance(mode === 'on')
    await sendMessage(chatId, mode === 'on' ? '🛠 Mode perawatan <b>diaktifkan</b>.' : '✅ Mode perawatan <b>dimatikan</b>.', {
      reply_markup: await adminPanel(),
    })
    return
  }
  if (cmd === '/broadcast') {
    // Ambil dari teks asli supaya baris baru tetap terjaga
    const body = text.replace(/^\S+\s*/, '').trim()
    if (!body) {
      await handleAdminAction(chatId, undefined, 'broadcast')
      return
    }
    await previewBroadcast(chatId, body)
  }
}

// Penerima broadcast: semua pengguna kecuali yang diblokir.
async function broadcastTargets(): Promise<number[]> {
  const [users, blocked] = await Promise.all([store.listUsers(), store.listBlocked().catch(() => [] as number[])])
  const skip = new Set(blocked)
  return users.filter((u) => !skip.has(u))
}

async function previewBroadcast(chatId: number, body: string) {
  if (body.length > 3500) {
    await sendMessage(chatId, '⚠️ Pengumuman terlalu panjang (maksimal 3500 karakter).', {
      reply_markup: await adminPanel(),
    })
    return
  }
  const users = await broadcastTargets()
  await store.setPending(chatId, body)
  await sendMessage(
    chatId,
    `📢 <b>Preview pengumuman</b>\n\n${escapeHtml(body)}\n\nKirim ke <b>${users.length}</b> pengguna?`,
    {
      reply_markup: {
        inline_keyboard: [
          [
            { text: `✅ Kirim ke ${users.length} pengguna`, callback_data: 'bc:yes' },
            { text: '❌ Batal', callback_data: 'bc:no' },
          ],
        ],
      },
    }
  )
}

async function handleBroadcastDecision(chatId: number, yes: boolean) {
  const body = await store.takePending(chatId)
  if (!body) {
    await sendMessage(chatId, '⚠️ Tidak ada pengumuman yang menunggu. Buat lagi dengan /broadcast.')
    return
  }
  if (!yes) {
    await sendMessage(chatId, '❌ Pengumuman dibatalkan.', { reply_markup: await adminPanel() })
    return
  }

  const users = await broadcastTargets()
  await sendMessage(chatId, `⏳ Mengirim ke ${users.length} pengguna…`)

  const text = `📢 <b>Pengumuman</b>\n\n${escapeHtml(body)}`
  const already = await store.sentSet(body)
  const t0 = Date.now()
  let ok = 0
  let fail = 0
  let left = 0

  for (let i = 0; i < users.length; i++) {
    const uid = users[i]
    // Sudah menerima pengumuman yang sama pada pengiriman sebelumnya
    if (already.has(uid)) continue
    // Sisakan waktu sebelum batas maxDuration (60 detik)
    if (Date.now() - t0 > 50_000) {
      left = users.slice(i).filter((u) => !already.has(u)).length
      break
    }
    try {
      await sendMessage(uid, text)
      await store.markSent(body, uid)
      ok++
    } catch (e) {
      fail++
      // Pengguna yang memblokir bot / akun nonaktif dibuang dari daftar
      if (/403|blocked|deactivated|chat not found/i.test(e instanceof Error ? e.message : '')) {
        await store.removeUser(uid)
      }
    }
    await sleep(40) // jaga di bawah batas kecepatan Telegram
  }

  await sendMessage(
    chatId,
    `✅ <b>Broadcast selesai</b>\nTerkirim: <b>${ok}</b> · Gagal: <b>${fail}</b>` +
      (left > 0
        ? `\n⚠️ Belum terkirim (waktu habis): <b>${left}</b>. Kirim ulang perintah /broadcast yang sama, hanya yang belum menerima yang akan dikirimi.`
        : ''),
    { reply_markup: await adminPanel() }
  )
}
