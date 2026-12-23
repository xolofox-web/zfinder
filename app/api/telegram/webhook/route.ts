// app/api/telegram/webhook/route.ts
import { NextResponse } from 'next/server'
import { findPresets, searchVideos, type BotPreset, type FindResult, type SearchItem } from '@/lib/zfinder-api'
import * as store from '@/lib/bot-store'
import { errorMessage, redactText } from '@/lib/error-redact'
import { makeQrPng } from '@/lib/qr'
import { guardVideoUrl } from '@/lib/link-guard'
import { DONATE_TEXT, donateKeyboard, withDonate } from '@/lib/donate'
import {
  TRACE_INFO_TEXT,
  traceCreatorSource,
  renderTraceProgress,
  isValidHandle,
  parseProfileInput,
  profileFromUrl,
  describeFailure,
  videoInfoFromApi,
  fetchTikTokOembed,
  type StepState,
  type TraceResult,
  type VideoInfo,
} from '@/lib/trace'
import { checkLink, filterAlive, splitLinks, type LinkCheck } from '@/lib/preset-health'
import { broadcastTargets, runBroadcast, sendDraft, summaryText, type Draft } from '@/lib/broadcast'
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

✅ <b>CEK LINK PRESET</b>\nPunya link preset Alight Motion dan ingin tahu masih aktif atau sudah mati? Tempel saja linknya ke sini atau pakai /cek.\n\n⭐ <b>FAVORIT, RIWAYAT &amp; POPULER</b>
Tekan ⭐ di bawah preset untuk menyimpannya. Buka lagi lewat menu Favorit atau Riwayat, atau lihat yang sedang ramai di Populer. Punya masukan? Kirim /saran.

🧭 <b>PENELUSURAN OTOMATIS</b>
Kalau videonya tidak mencantumkan preset, ZFinder menelusuri profil kreator sampai Saluran WhatsApp, Channel YouTube, Instagram, atau halaman website yang dibagikannya — termasuk membuka tautan perantara sampai 2 tingkat kalau perlu. Mau langsung ke profil? Kirim <code>/telusuri @username</code> atau tempel link profil TikTok-nya. Lihat alurnya lewat /alur.

💖 <b>DUKUNG ZFINDER</b>
ZFinder gratis dipakai. Kalau terbantu, kamu bisa berdonasi lewat /donasi. Sifatnya sukarela.

⚙️ <b>INFORMASI TAMBAHAN</b>
<blockquote>🟢 Sesi aktif selama digunakan.
⏱️ Sesi berhenti otomatis setelah 30 menit tanpa aktivitas.
📌 Link preset hanya tersedia jika pembuat video mencantumkannya di deskripsi atau komentar.</blockquote>

━━━━━━━━━━━━━━━━━━

<b>TIPS:</b> Pastikan link video yang dikirim benar agar proses pencarian berjalan dengan lancar.`

// Dikirim hanya sekali, ke pengguna yang BENAR-BENAR baru pertama kali /start.
const ONBOARDING_TEXT = `👋 <b>HAI, SELAMAT DATANG DI ZFINDER!</b>

Senang kamu mampir. ZFinder bantu kamu nemuin link preset Alight Motion dari video TikTok / Instagram yang kamu suka — tinggal kirim link-nya atau cari pakai judul lagu.

<b>Biar langsung kebayang, ini 3 langkah awalnya:</b>

<blockquote>1️⃣ <b>Kirim link video</b>
Salin link TikTok/Instagram, tempel di sini. ZFinder otomatis cari preset-nya.</blockquote>

<blockquote>2️⃣ <b>Atau cari pakai judul lagu</b>
Nggak punya link? Ketik aja judul lagunya lewat tombol 🔎 Cari Lagu.</blockquote>

<blockquote>3️⃣ <b>Simpan yang kamu suka</b>
Tekan ⭐ di bawah preset buat simpan ke Favorit. Kamu juga bakal otomatis dikasih tahu kalau link preset favoritmu ternyata mati.</blockquote>

Semua menu ada di tombol bawah ini. Kalau bingung kapan aja, tinggal ketik /help. Yuk coba kirim link pertamamu! 🚀`

const SEARCH_PROMPT = '🔎 Ketik judul lagu yang mau dicari:'
const SARAN_PROMPT = '💬 Ketik saran atau masukan kamu untuk admin:'
const CHECK_PROMPT = '✅ Tempel link preset Alight Motion yang mau dicek (boleh beberapa):'

// Bagian pesan Telegram yang dipakai bot tapi belum ada di tipe TgUpdate.
type RawFrom = { username?: string; first_name?: string; last_name?: string }
type RawMsg = {
  from?: RawFrom
  photo?: { file_id: string }[]
  caption?: string
  reply_to_message?: { text?: string }
}
const whoOf = (f?: RawFrom): store.Who | undefined =>
  f ? { username: f.username ?? '', name: [f.first_name, f.last_name].filter(Boolean).join(' ') } : undefined

const INACTIVE_TEXT =
  '⏸ <b>Sesi tidak aktif</b>\nBot berhenti karena 30 menit tidak dipakai (atau belum dimulai).\n\nTekan <b>Start</b> untuk mulai lagi.'

// Tombol Start (dipakai saat sesi belum / tidak aktif)
const START_INLINE = {
  inline_keyboard: [[{ text: '▶️ Start', callback_data: 'session:start' }]],
}

// Menu tombol, menempel di pesan bot.
const MENU_INLINE = {
  inline_keyboard: [
    [
      { text: '🔗 Kirim Link', callback_data: 'menu:link' },
      { text: '🔎 Cari Lagu', callback_data: 'menu:search' },
    ],
    [
      { text: '⭐ Favorit', callback_data: 'menu:fav' },
      { text: '🕘 Riwayat', callback_data: 'menu:hist' },
    ],
    [
      { text: '🔥 Populer', callback_data: 'menu:trend' },
      { text: '✅ Cek Preset', callback_data: 'menu:check' },
    ],
    [
      { text: '❓ Bantuan', callback_data: 'menu:help' },
      { text: '⏹ Stop', callback_data: 'session:stop' },
    ],
  ],
}

// Menu + tombol donasi (hanya dipakai di pesan bantuan, supaya tidak mengganggu).
const HELP_INLINE = withDonate(MENU_INLINE)

// Tombol ikon versi lama (keyboard di bawah kolom ketik).
const LEGACY_ICONS = ['🔗', '🔎', '❓']

const MAX_PRESETS = 6
const LIST_PAGE = 5 // jumlah item per halaman di Favorit & Riwayat

// Notifikasi singkat (toast) yang muncul di atas layar saat tombol ditekan.
type Toast = { text: string; alert?: boolean }
// Aksi yang jawabannya (toast) dikirim SETELAH selesai; selama itu Telegram menampilkan indikator loading di tombol.
const TOAST_ACTIONS = /^(fav:|unfav:|favdel:|favclr:y|histdel:|histclr:y)/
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
  // Timeout / koneksi putus ke server pencari: pesan teknisnya ("This operation was aborted") tidak berguna bagi pengguna.
  if (/aborted|timeout|timed out|fetch failed|econn|etimedout/i.test(msg)) {
    return 'Server pencari sedang lambat atau tidak merespons. Coba kirim ulang link-nya sebentar lagi.'
  }
  if (ADMIN_IDS.has(chatId)) return msg
  return /\[bot-store\]|supabase|schema cache|postgrest|jwt/i.test(msg)
    ? 'Terjadi gangguan sementara. Coba lagi beberapa saat lagi.'
    : msg
}

async function handleError(chatId: number, e: unknown, requestId?: string | null) {
  console.error('[webhook]', redactText(errorMessage(e), 1000))
  await store.logBotError({
    source: 'telegram_webhook',
    functionName: 'handleError',
    error: e,
    route: '/api/telegram/webhook',
    httpStatus: 500,
    requestId: requestId ?? null,
  }).catch(() => undefined)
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
// `pre` = hasil yang sudah dimulai lebih awal (bersamaan dengan pemeriksaan blokir/perawatan),
// jadi tidak perlu menunggu satu putaran database lagi.
async function touchSession(chatId: number, pre?: Promise<boolean>): Promise<boolean> {
  return pre ?? store.sessionTouch(chatId)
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
  const requestId = req.headers.get('x-vercel-id') ?? req.headers.get('x-request-id') ?? null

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
    // Cek sesi dimulai sekarang, berbarengan dengan pemeriksaan blokir/perawatan.
    const cbSession = cbChatId !== undefined ? store.sessionTouch(cbChatId) : undefined
    cbSession?.catch(() => undefined) // cegah "unhandled rejection" kalau hasilnya tidak terpakai
    const deferAck = typeof cb.data === 'string' && TOAST_ACTIONS.test(cb.data)
    const ack = deferAck ? undefined : answerCallbackQuery(cb.id).catch(() => undefined)
    let toast: Toast | undefined
    // Apakah tombol "Laporkan" di pesan ini sudah ditekan (supaya tidak hilang saat tombol Favorit berubah)?
    const cbReported = JSON.stringify(
      (cb.message as unknown as { reply_markup?: unknown } | undefined)?.reply_markup ?? ''
    ).includes('Sudah dilaporkan')
    if (cbChatId !== undefined) {
      const cbMessageId = (cb.message as unknown as { message_id?: number } | undefined)?.message_id
      try {
        const cbFrom = (cb as unknown as { from?: RawFrom }).from
        const [, ok] = await Promise.all([
          cbChatId > 0 ? store.touchUser(cbChatId, whoOf(cbFrom)) : undefined,
          allowed(cbChatId),
        ])
        if (ok) toast = (await handleCallback(base, cbChatId, cb.data, cbMessageId, cbReported, cbSession)) || undefined
      } catch (e) {
        await handleError(cbChatId, e, requestId)
      }
    }
    if (deferAck) {
      await tgCall('answerCallbackQuery', {
        callback_query_id: cb.id,
        ...(toast ? { text: toast.text, show_alert: !!toast.alert } : {}),
      })
    } else {
      await ack
    }
    return NextResponse.json({ ok: true })
  }

  const msg = update.message
  const raw = msg as unknown as RawMsg | undefined
  const photoId = raw?.photo?.length ? raw.photo[raw.photo.length - 1].file_id : undefined
  const text = (msg?.text ?? raw?.caption ?? '').trim()
  if (!msg || (!text && !photoId)) return NextResponse.json({ ok: true })

  const chatId = msg.chat.id
  const isPrivate = msg.chat.type === 'private'

  // Foto hanya dipakai admin: balasan untuk prompt Broadcast (pengumuman bergambar).
  if (photoId) {
    const prompt = raw?.reply_to_message?.text ?? ''
    if (isPrivate && ADMIN_IDS.has(chatId) && prompt.startsWith(BROADCAST_PROMPT)) {
      try {
        await previewBroadcast(chatId, text, photoId)
      } catch (e) {
        await handleError(chatId, e, requestId)
      }
    }
    return NextResponse.json({ ok: true })
  }

  // Diproses sebelum respons dikirim: di serverless, proses yang dibiarkan jalan
  // setelah respons bisa dimatikan di tengah jalan.
  const msgSession = store.sessionTouch(chatId)
  msgSession.catch(() => undefined) // cegah "unhandled rejection" kalau hasilnya tidak terpakai

  // Onboarding: hanya untuk /start, dicek SEBELUM touchUser() supaya belum ter-upsert
  // (kalau dibarengkan lewat Promise.all, urutan keduanya ke database tidak terjamin).
  const cmd0 = text.split(/\s+/)[0]?.toLowerCase()
  const isStartCmd = cmd0 === '/start' || cmd0 === '/menu'
  let isNewUser = false
  if (isPrivate && isStartCmd) {
    isNewUser = !(await store.isKnownUser(chatId).catch(() => true))
  }

  try {
    const [, ok] = await Promise.all([
      isPrivate ? store.touchUser(chatId, whoOf(raw?.from)).catch(() => undefined) : undefined,
      allowed(chatId, isPrivate),
    ])
    if (ok) {
      await handleMessage(base, chatId, text, isPrivate, msg.reply_to_message?.text, msgSession, isNewUser)
    }
  } catch (e) {
    await handleError(chatId, e, requestId)
  }

  return NextResponse.json({ ok: true })
}

async function handleCallback(
  base: string,
  chatId: number,
  data?: string,
  messageId?: number,
  reported = false,
  sessionP?: Promise<boolean>
): Promise<Toast | void> {
  if (data === 'noop') return

  // Tombol "Telusuri profil" di bawah info video
  if (data?.startsWith('tr:')) {
    const name = data.slice(3)
    if (isValidHandle(name)) await traceCreator(chatId, name, { manual: true })
    return
  }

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
  if (!(await touchSession(chatId, sessionP))) {
    await notifyInactive(chatId)
    return
  }

  if (data?.startsWith('page:')) {
    await handleSearchPage(chatId, messageId, data.slice(5))
    return
  }

  if (data?.startsWith('rp:')) {
    await handleReport(chatId, messageId, data.slice(3))
    return
  }

  // Favorit
  if (data?.startsWith('fav:')) return handleFavorite(chatId, messageId, data.slice(4), reported)
  if (data?.startsWith('unfav:')) return handleUnfavorite(chatId, messageId, data.slice(6), reported)
  if (data?.startsWith('favpg:')) {
    await showView(chatId, messageId, await renderFavorites(chatId, Number(data.slice(6))))
    return
  }
  if (data?.startsWith('favdel:')) return handleFavDel(chatId, messageId, data.slice(7))
  if (data === 'favclr') {
    const { total } = await store.listFavorites(chatId, 1, 0)
    await showView(
      chatId,
      messageId,
      total > 0 ? confirmClear('favorit', total, 'favclr:y', 'favpg:0') : await renderFavorites(chatId)
    )
    return
  }
  if (data === 'favclr:y') return handleFavClear(chatId, messageId)

  // Riwayat
  if (data?.startsWith('hpg:')) {
    await showView(chatId, messageId, await renderHistory(chatId, Number(data.slice(4))))
    return
  }
  if (data?.startsWith('histdel:')) return handleHistDel(chatId, messageId, data.slice(8))
  if (data === 'histclr') {
    const { total } = await store.listHistory(chatId, 1, 0)
    await showView(
      chatId,
      messageId,
      total > 0 ? confirmClear('riwayat', total, 'histclr:y', 'hpg:0') : await renderHistory(chatId)
    )
    return
  }
  if (data === 'histclr:y') return handleHistClear(chatId, messageId)

  if (data?.startsWith('hist:')) {
    const videoUrl = await store.getHistoryVideo(chatId, data.slice(5))
    if (!videoUrl) {
      await sendMessage(chatId, '⚠️ Riwayat itu sudah tidak ditemukan.', { reply_markup: MENU_INLINE })
      return
    }
    await doFind(base, chatId, videoUrl)
    return
  }

  if (data?.startsWith('pq:') || data?.startsWith('pv:')) {
    await handleTrendPick(base, chatId, data[1] as 'q' | 'v', Number(data.slice(3)))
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
    await sendMessage(chatId, BOT_HELP, { reply_markup: HELP_INLINE })
  } else if (data === 'menu:alur') {
    await sendMessage(chatId, TRACE_INFO_TEXT, { reply_markup: MENU_INLINE })
  } else if (data === 'menu:check') {
    await sendMessage(chatId, `${CHECK_PROMPT}\n<i>Contoh: https://alightcreative.com/am/share/…</i>`, {
      reply_markup: { force_reply: true, input_field_placeholder: 'Link preset…' },
    })
  } else if (data === 'menu:fav') {
    sendChatAction(chatId, 'typing').catch(() => undefined)
    await showView(chatId, undefined, await renderFavorites(chatId))
  } else if (data === 'menu:hist') {
    sendChatAction(chatId, 'typing').catch(() => undefined)
    await showView(chatId, undefined, await renderHistory(chatId))
  } else if (data === 'menu:trend') {
    await showView(chatId, undefined, await renderTrending())
  }
}

async function handleMessage(
  base: string,
  chatId: number,
  text: string,
  isPrivate: boolean,
  replyText?: string,
  sessionP?: Promise<boolean>,
  isNewUser = false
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

  // Admin membalas prompt "Ketik ID ..." (cek pengguna) atau "Balas ke ..." (saran)
  if (isPrivate && ADMIN_IDS.has(chatId) && !cmd && replyText?.startsWith(USERINFO_PROMPT)) {
    await showUserInfo(chatId, text)
    return
  }
  const replyTo = replyText?.match(/^✉️ Balas ke (\d+):/)
  if (isPrivate && ADMIN_IDS.has(chatId) && !cmd && replyTo) {
    await sendAdminReply(chatId, Number(replyTo[1]), text)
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
  if (isPrivate && ADMIN_IDS.has(chatId) && ['/admin', '/stats', '/broadcast', '/reports', '/block', '/unblock', '/maint', '/user', '/jadwal'].includes(cmd)) {
    await handleAdmin(chatId, cmd, text)
    return
  }

  // /start (dan /menu) selalu diizinkan: memulai / memperbarui sesi
  if (cmd === '/start' || cmd === '/menu') {
    await startSession(chatId)
    // Pengguna baru dapat pesan onboarding (sekali saja); pengguna lama tetap pesan START biasa.
    await sendMessage(chatId, isNewUser && cmd === '/start' ? ONBOARDING_TEXT : START_TEXT, {
      reply_markup: MENU_INLINE,
    })
    return
  }

  // Gerbang sesi: selain Start, semua diabaikan kalau sesi tidak aktif.
  if (!(await touchSession(chatId, sessionP))) {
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

  // Fitur pengguna: favorit, riwayat, populer, saran
  if (cmd === '/favorit' || cmd === '/fav') {
    await showView(chatId, undefined, await renderFavorites(chatId))
    return
  }
  if (cmd === '/riwayat' || cmd === '/history') {
    await showView(chatId, undefined, await renderHistory(chatId))
    return
  }
  if (cmd === '/populer' || cmd === '/trending') {
    await showView(chatId, undefined, await renderTrending())
    return
  }
  if (cmd === '/saran') {
    if (!arg) {
      await sendMessage(chatId, SARAN_PROMPT, {
        reply_markup: { force_reply: true, input_field_placeholder: 'Tulis saranmu…' },
      })
    } else {
      await submitFeedback(chatId, arg)
    }
    return
  }
  if (replyText?.startsWith(SARAN_PROMPT) && !cmd) {
    await submitFeedback(chatId, text)
    return
  }

  // Cek link preset: lewat /cek, balasan prompt, atau menempel link Alight Motion langsung
  if (cmd === '/cek' || (replyText?.startsWith(CHECK_PROMPT) && !cmd)) {
    const src = cmd === '/cek' ? arg : text
    if (!src) {
      await sendMessage(chatId, `${CHECK_PROMPT}\n<i>Contoh: https://alightcreative.com/am/share/…</i>`, {
        reply_markup: { force_reply: true, input_field_placeholder: 'Link preset…' },
      })
    } else {
      await checkPresetLinks(chatId, src)
    }
    return
  }

  // Jawaban untuk pertanyaan "Ketik judul lagu..." → langsung dicari
  if (replyText?.startsWith(SEARCH_PROMPT) && !cmd && !url) {
    await doSearch(base, chatId, text)
    return
  }

  if (cmd === '/help') {
    await sendMessage(chatId, BOT_HELP, { reply_markup: HELP_INLINE })
    return
  }

  // Penjelasan alur penelusuran preset
  if (cmd === '/alur') {
    await sendMessage(chatId, TRACE_INFO_TEXT, { reply_markup: MENU_INLINE })
    return
  }

  // Telusuri profil kreator langsung (tanpa mencari video dulu)
  if (cmd === '/telusuri' || cmd === '/profil') {
    const name = parseProfileInput(arg)
    if (!name) {
      await sendMessage(
        chatId,
        '⚠️ Format: <code>/telusuri @username</code>\n<i>Bisa juga dengan link profil TikTok, mis. https://www.tiktok.com/@username</i>',
        { reply_markup: MENU_INLINE }
      )
      return
    }
    await traceCreator(chatId, name, { manual: true })
    return
  }

  // Admin: catatan teknis penelusuran, untuk mengetahui di langkah mana yang gagal.
  if (cmd === '/tracedebug' && isPrivate && ADMIN_IDS.has(chatId)) {
    await traceDebug(base, chatId, arg)
    return
  }

  // Donasi (sukarela) lewat website
  if (cmd === '/donasi' || cmd === '/donate' || cmd === '/traktir') {
    await sendMessage(chatId, DONATE_TEXT, { reply_markup: donateKeyboard() })
    return
  }

  if (cmd === '/find') {
    if (!url) {
      await sendMessage(chatId, '⚠️ Format: <code>/find https://www.tiktok.com/...</code>')
      return
    }
    const lk = splitLinks(text)
    if (lk.preset.length > 0 && lk.other.length === 0) {
      await checkPresetLinks(chatId, text)
    } else {
      const g = guardVideoUrl(text)
      if (!g.ok) {
        await sendMessage(chatId, g.message, { reply_markup: MENU_INLINE })
        return
      }
      await doFind(base, chatId, g.url)
    }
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
    // Link profil TikTok (bukan link video): telusuri profilnya langsung.
    const profName = profileFromUrl(text)
    if (profName) {
      await traceCreator(chatId, profName, { manual: true })
      return
    }
    const lk = splitLinks(text)
    if (lk.preset.length > 0 && lk.other.length === 0) {
      // Link preset Alight Motion (bukan link video): cek apakah masih aktif
      await checkPresetLinks(chatId, text)
    } else if (url) {
      const g = guardVideoUrl(text)
      if (!g.ok) {
        await sendMessage(chatId, g.message, { reply_markup: MENU_INLINE })
        return
      }
      await doFind(base, chatId, g.url)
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
// 'unknown' = permintaan kena timeout: Telegram bisa saja tetap mengirimnya,
// jadi jangan coba cara lain (mencegah pesan dobel).
type SendState = 'ok' | 'fail' | 'unknown'

async function tgSend(method: string, payload: Record<string, unknown>, timeoutMs = 15_000): Promise<SendState> {
  const token = process.env.TELEGRAM_BOT_TOKEN
  if (!token) return 'fail'
  try {
    const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(timeoutMs),
    })
    const json = (await res.json().catch(() => null)) as { ok?: boolean } | null
    return json?.ok ? 'ok' : 'fail'
  } catch (e) {
    return e instanceof Error && (e.name === 'TimeoutError' || e.name === 'AbortError') ? 'unknown' : 'fail'
  }
}

// Versi sederhana (edit pesan, jawab tombol, dll). Tidak lagi bisa menggantung tanpa batas waktu.
async function tgCall(method: string, payload: Record<string, unknown>): Promise<boolean> {
  return (await tgSend(method, payload)) !== 'fail'
}

// ---------- pesan status (berubah selagi diproses) ----------
//
// Dipakai saat pencarian harus menunggu API luar (bukan dari cache), supaya pengguna
// tau bot SEDANG bekerja, bukan macet. sendMessage() biasa (lib/telegram) tidak
// mengembalikan message_id, jadi di sini panggil Bot API langsung untuk dapat id-nya.

async function sendStatus(chatId: number, text: string): Promise<number | undefined> {
  const token = process.env.TELEGRAM_BOT_TOKEN
  if (!token) return undefined
  try {
    const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId, text, parse_mode: 'HTML' }),
      signal: AbortSignal.timeout(10_000),
    })
    const json = (await res.json().catch(() => null)) as { ok?: boolean; result?: { message_id?: number } } | null
    return json?.ok ? json.result?.message_id : undefined
  } catch {
    return undefined
  }
}

// Ganti isi pesan status (mis. dari "mencari video" -> "mengecek preset"). Gagal diam-diam.
function editStatus(chatId: number, messageId: number | undefined, text: string) {
  if (!messageId) return
  tgCall('editMessageText', { chat_id: chatId, message_id: messageId, text, parse_mode: 'HTML' }).catch(() => undefined)
}

// Hapus pesan status begitu hasil asli mulai dikirim. Gagal diam-diam (mis. sudah dihapus pengguna).
function deleteStatus(chatId: number, messageId: number | undefined) {
  if (!messageId) return
  tgCall('deleteMessage', { chat_id: chatId, message_id: messageId }).catch(() => undefined)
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
      signal: AbortSignal.timeout(15_000),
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
      signal: AbortSignal.timeout(30_000),
    })
    const json = (await res.json().catch(() => null)) as { ok?: boolean } | null
    if (!json?.ok) console.error('[webhook] unggah video ditolak', res.status, JSON.stringify(json).slice(0, 200))
    return !!json?.ok
  } catch (e) {
    console.error('[webhook] unggah video gagal', e)
    return false
  }
}

// Kirim foto dari data (bukan URL) lewat multipart, dipakai untuk gambar QR buatan sendiri.
// 'unknown' = timeout; Telegram bisa saja tetap mengirimnya, jadi jangan kirim ulang.
async function tgSendPhotoFile(
  chatId: number,
  png: ArrayBuffer,
  caption: string,
  reply_markup: Record<string, unknown>
): Promise<SendState> {
  const token = process.env.TELEGRAM_BOT_TOKEN
  if (!token) return 'fail'
  try {
    const form = new FormData()
    form.append('chat_id', String(chatId))
    form.append('caption', caption)
    form.append('parse_mode', 'HTML')
    form.append('reply_markup', JSON.stringify(reply_markup))
    form.append('photo', new Blob([png], { type: 'image/png' }), 'qr.png')
    const res = await fetch(`https://api.telegram.org/bot${token}/sendPhoto`, {
      method: 'POST',
      body: form,
      signal: AbortSignal.timeout(15_000),
    })
    const json = (await res.json().catch(() => null)) as { ok?: boolean } | null
    return json?.ok ? 'ok' : 'fail'
  } catch (e) {
    return e instanceof Error && (e.name === 'TimeoutError' || e.name === 'AbortError') ? 'unknown' : 'fail'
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
  video: Record<string, unknown>,
  traceName?: string
) {
  const reply_markup = {
    inline_keyboard: [
      [{ text: '▶️ Buka video', url: videoUrl }],
      ...(traceName ? [[{ text: `🧭 Telusuri profil @${traceName}`, callback_data: `tr:${traceName}` }]] : []),
    ],
  }

  const mediaUrl = pickUrl(video, ['videoUrl', 'playUrl', 'play', 'downloadUrl', 'video_url', 'mp4', 'nowm'])
  const coverUrl = pickUrl(video, ['cover', 'coverUrl', 'thumbnail', 'thumb', 'image', 'originCover'])

  if (mediaUrl) {
    // Dibatasi 8 detik. Kalau timeout, Telegram mungkin tetap mengirimnya -> jangan unduh/unggah ulang.
    const r = await tgSend(
      'sendVideo',
      { chat_id: chatId, video: mediaUrl, caption, parse_mode: 'HTML', supports_streaming: true, reply_markup },
      8_000
    )
    if (r === 'ok') return
    if (await tgUploadVideo(chatId, mediaUrl, caption, reply_markup)) return
  }

  if (coverUrl) {
    const r = await tgSend(
      'sendPhoto',
      { chat_id: chatId, photo: coverUrl, caption, parse_mode: 'HTML', reply_markup },
      8_000
    )
    if (r !== 'fail') return
  }

  await sendMessage(chatId, caption, { reply_markup })
}

// ---------- /find ----------

// Tipe hasil findPresets (dipakai supaya hasil cache bertipe sama).
type Found = Awaited<ReturnType<typeof findPresets>>

// Pengecekan link preset ditunggu paling lama segini. Lewat dari itu semua link dianggap hidup,
// supaya hasil tidak tertahan oleh satu link yang lambat.
const HEALTH_BUDGET_MS = 3_000

function withTimeout<T>(p: Promise<T>, ms: number, fallback: T): Promise<T> {
  return new Promise<T>((resolve) => {
    const t = setTimeout(() => resolve(fallback), ms)
    p.then(
      (v) => {
        clearTimeout(t)
        resolve(v)
      },
      () => {
        clearTimeout(t)
        resolve(fallback)
      }
    )
  })
}

// Kunci per pengguna+link: mencegah hasil ganda kalau link dikirim berulang kali
// atau Telegram mengirim ulang update yang sama saat proses masih berjalan.
async function doFind(base: string, chatId: number, videoUrl: string) {
  const key = `find:${chatId}:${store.normalizeUrl(videoUrl)}`.slice(0, 200)
  // Kunci dan cache dicek bersamaan: satu putaran ke database, bukan dua.
  const [got, cached] = await Promise.all([
    store.tryLock(key, 60).catch(() => true), // kalau DB bermasalah, tetap lanjut
    store.getFindCache(videoUrl).catch(() => null),
  ])
  if (!got) {
    await sendMessage(chatId, '⏳ Link ini sedang diproses, tunggu sebentar ya.')
    return
  }
  try {
    await runFind(base, chatId, videoUrl, cached as unknown as Found | null)
  } finally {
    await store.unlock(key).catch(() => undefined)
  }
}

async function runFind(base: string, chatId: number, videoUrl: string, cached: Found | null) {
  // Statistik & indikator "mengetik" tidak ditunggu: jalan di belakang, baru ditunggu di akhir.
  const side: Promise<unknown>[] = [
    sendChatAction(chatId, 'typing').catch(() => undefined),
    store.incr('find').catch(() => undefined),
  ]
  if (chatId > 0) side.push(store.userHit(chatId, 'find').catch(() => undefined))

  // Pesan status: cuma muncul kalau memang harus nunggu API luar (bukan dari cache),
  // supaya pengguna tau bot BENERAN sedang mencari, bukan macet.
  const statusIdP = cached ? Promise.resolve(undefined) : sendStatus(chatId, '🔍 Mencari video & preset…\n⏳ Mohon tunggu sebentar')

  // Pakai cache dulu supaya link yang sama tidak diambil ulang dari API.
  let found = cached
  if (found) {
    side.push(store.incr('cache_hit').catch(() => undefined))
  } else {
    try {
      found = await withRetry(() => findPresets(base, videoUrl))
    } catch (e) {
      // API pencari gagal / timeout: jangan berhenti. Ambil nama kreator dari oEmbed TikTok lalu langsung telusuri sumbernya.
      console.error('[webhook] findPresets gagal, memakai penelusuran langsung', e)
      const vi = await fetchTikTokOembed(videoUrl).catch(() => null)
      deleteStatus(chatId, await statusIdP)
      if (!vi?.author) throw e
      await sendMessage(chatId, `⚠️ <b>Server pencari lambat</b>\n╰ Langsung menelusuri sumber <b>@${escapeHtml(vi.author)}</b>.`).catch(() => undefined)
      await traceCreator(chatId, vi.author, { video: vi })
      await Promise.all(side)
      return
    }
    side.push(store.setFindCache(videoUrl, found as unknown as FindResult).catch(() => undefined))
  }
  const { video, presets: all } = found
  const statusId = await statusIdP
  // Video sudah ketemu, tapi presetnya masih dicek hidup/mati -> ganti isi pesan statusnya.
  editStatus(chatId, statusId, '✅ Video ditemukan\n⏳ Mengecek status preset…')

  // 1) Info video langsung dikirim, tanpa menunggu pengecekan preset.
  const lines = [
    `🎬 <b>${escapeHtml(handle(video.author))}</b>`,
    `👁 ${fmtNum(video.views)}  ·  ❤️ ${fmtNum(video.likes)}  ·  💬 ${fmtNum(video.comments)}`,
  ]
  if (video.musicTitle) lines.push(`🎵 <i>${escapeHtml(video.musicTitle)}</i>`)
  // Hasil asli mau mulai dikirim -> pesan status dihapus di sini (bukan ditunggu).
  deleteStatus(chatId, statusId)
  const videoSent = sendVideoInfo(
    chatId,
    lines.join('\n'),
    videoUrl,
    video as unknown as Record<string, unknown>,
    traceHandle(video.author)
  ).catch(
    (e) => console.error('[webhook] gagal kirim info video', e)
  )

  // 2) Selagi video terkirim: ambil jumlah laporan dan cek link preset (bersamaan, dengan batas waktu).
  const [counts, hl] = await Promise.all([
    store.reportCounts(all.map((p) => p.url)).catch(() => ({}) as Record<string, number>),
    withTimeout(filterAlive(all), HEALTH_BUDGET_MS, { alive: all, dead: [] as typeof all, newlyDead: 0 }),
  ])
  const hidden = (url: string) => (counts[url] ?? 0) >= store.REPORT_HIDE
  const visible = all.filter((p) => !hidden(p.url))
  const aliveUrls = new Set(hl.alive.map((p) => p.url))
  const presets = visible.filter((p) => aliveUrls.has(p.url))
  const dead = hl.dead.filter((p) => !hidden(p.url))
  const shown = presets.slice(0, MAX_PRESETS)

  // 3) Tombol Favorit / Laporkan disiapkan selagi video masih terkirim.
  //    Kalau satu referensi gagal disimpan, presetnya tetap tampil (tanpa tombol itu).
  const refsP = Promise.all(
    shown.map((p) => store.saveRef({ url: p.url, videoUrl, author: p.author || video.author }).catch(() => undefined))
  )
  const favsP: Promise<Set<string>> =
    chatId > 0
      ? store.favoriteUrls(chatId, shown.map((p) => p.url)).catch(() => new Set<string>())
      : Promise.resolve(new Set<string>())

  side.push(store.incr(presets.length === 0 ? 'find_empty' : 'find_ok').catch(() => undefined))
  if (hl.newlyDead > 0) side.push(store.incr('dead_auto').catch(() => undefined))
  if (presets.length > 0) {
    // Riwayat pengguna + data "Populer"
    const label = `${handle(video.author)}${video.musicTitle ? ' · ' + video.musicTitle : ''}`.slice(0, 80)
    side.push(store.trackTrend('v', store.normalizeUrl(videoUrl), label, videoUrl).catch(() => undefined))
    if (chatId > 0) {
      side.push(
        store
          .addHistory(chatId, {
            videoUrl,
            author: video.author,
            title: video.musicTitle || '',
            presets: presets.length,
          })
          .catch(() => undefined)
      )
    }
  }

  // 4) Urutan tetap: video dulu, baru preset 1..N (berurutan, jadi tidak pernah tertukar).
  await videoSent

  if (presets.length === 0) {
    if (all.length > 0) {
      await sendMessage(
        chatId,
        visible.length === 0
          ? '⚠️ <b>Preset tidak tersedia</b>\n╰ Semua preset video ini dilaporkan mati oleh pengguna lain.'
          : '⚠️ <b>Preset tidak tersedia</b>\n╰ Semua preset video ini sudah tidak aktif.'
      )
    }
    // Tidak ada preset yang bisa dipakai: telusuri profil kreator -> Saluran WhatsApp.
    await traceCreator(chatId, video.author, {
      hadDead: all.length > 0,
      video: videoInfoFromApi(video as unknown as Record<string, unknown>, videoUrl),
    }).catch(async (e) => {
      await store.logBotError({
        source: 'telegram_webhook',
        functionName: 'handleFind.traceFallback',
        error: e,
        route: '/api/telegram/webhook',
      }).catch(() => undefined)
      console.error('[webhook] penelusuran gagal', redactText(errorMessage(e), 1000))
      await sendMessage(chatId, all.length > 0 ? '⚠️ Penelusuran profil kreator gagal dijalankan.' : TRACE_NOT_FOUND).catch(
        () => undefined
      )
    })
    await Promise.all(side)
    return
  }

  const [refIds, favSet] = await Promise.all([refsP, favsP])
  let failed = 0
  for (let i = 0; i < shown.length; i++) {
    try {
      await sendPreset(chatId, shown[i], i + 1, presets.length, video.author, videoUrl, counts[shown[i].url] ?? 0, refIds[i], favSet.has(shown[i].url))
    } catch (e) {
      failed++
      console.error('[webhook] gagal kirim preset', i + 1, e)
    }
  }

  // Catatan penutup digabung jadi satu pesan (sebelumnya bisa sampai tiga pesan terpisah).
  const notes: string[] = []
  if (failed > 0) notes.push(`⚠️ ${failed} preset gagal terkirim.\n╰ Kirim ulang link videonya untuk mencoba lagi.`)
  if (presets.length > shown.length) {
    notes.push(`➕ ${presets.length - shown.length} preset lainnya ada di website ZFinder.`)
  }
  if (dead.length > 0) notes.push(`🧹 <i>${dead.length} preset mati disembunyikan.</i>`)
  if (notes.length > 0) await sendMessage(chatId, notes.join('\n\n')).catch(() => undefined)

  await Promise.all(side)
}

// ---------- penelusuran profil kreator -> Saluran WhatsApp ----------

const LINE = '━━━━━━━━━━━━━━━'

const TRACE_NOT_FOUND =
  '❌ <b>Preset tidak ditemukan</b>\n╰ Preset hanya bisa ditemukan kalau pembuat video mencantumkan link-nya (deskripsi, komentar, atau sumber lain milik kreator).'

const TRACE_NOTE = `\n\n${LINE}\n<i>Hasil diambil dari bio, komentar, deskripsi video, dan postingan publik kreator.</i>`

const TRACE_INFO_BTN = { text: 'ℹ️ Alur penelusuran', callback_data: 'menu:alur' }

type TraceOpts = {
  manual?: boolean // dipicu pengguna langsung (/telusuri, link profil, tombol), bukan dari pencarian video
  hadDead?: boolean // video punya preset tapi semuanya mati / dilaporkan
  video?: VideoInfo // video yang dicari: dipakai untuk mencocokkan postingan kreator
}

// Nama pengguna TikTok yang valid dari data video, atau undefined.
function traceHandle(author?: string): string | undefined {
  const n = String(author ?? '').trim().replace(/^@+/, '')
  return isValidHandle(n) ? n : undefined
}

// Tombol URL hanya untuk link yang pasti diterima Telegram.
const urlOk = (u: string) => {
  try {
    return new URL(u).protocol === 'https:' && u.length <= 500
  } catch {
    return false
  }
}

// "host/path" singkat untuk daftar tautan yang diperiksa.
function shortUrl(u: string): string {
  try {
    const x = new URL(u)
    return `${x.hostname.replace(/^www\./, '')}${x.pathname !== '/' ? x.pathname : ''}`.slice(0, 45)
  } catch {
    return u.slice(0, 45)
  }
}

function linkLabel(u: string): string {
  try {
    const x = new URL(u)
    return `🔗 ${x.hostname.replace(/^www\./, '')}${x.pathname !== '/' ? x.pathname : ''}`.slice(0, 40)
  } catch {
    return '🔗 Buka link'
  }
}

// Kirim pesan hasil penelusuran; kalau Telegram menolak tombol linknya, kirim ulang tanpa tombol link.
async function sendTraceMessage(chatId: number, text: string, rows: Btn[][]) {
  try {
    await sendMessage(chatId, text, { reply_markup: { inline_keyboard: rows } })
  } catch {
    await sendMessage(chatId, text, { reply_markup: { inline_keyboard: [[TRACE_INFO_BTN]] } })
  }
}

async function traceCreator(chatId: number, author?: string, opts: TraceOpts = {}) {
  const name = traceHandle(author)
  const notFound = opts.hadDead
    ? '🔎 <b>Tidak ada preset pengganti</b>\n╰ Penelusuran profil kreator tidak menemukan hasil.'
    : opts.manual
      ? '❌ <b>Belum ada preset</b>\n╰ Tidak ditemukan dari profil ini.'
      : TRACE_NOT_FOUND
  if (!name) {
    await sendMessage(chatId, opts.manual ? '⚠️ Nama pengguna TikTok tidak valid.' : notFound)
    return
  }
  // Satu penelusuran per pengguna+kreator sekali waktu (mencegah pengulangan beruntun).
  const key = `trace:${chatId}:${name.toLowerCase()}`.slice(0, 200)
  const got = await store.tryLock(key, 90).catch(() => true)
  if (!got) {
    if (opts.manual) {
      await sendMessage(
        chatId,
        `⏳ <b>@${escapeHtml(name)}</b> masih ditelusuri atau baru selesai.\n💡 Coba lagi sebentar lagi.`
      )
    }
    return
  }

  const states: StepState[] = ['wait', 'wait', 'wait', 'wait']
  const statusId = await sendStatus(chatId, renderTraceProgress(name, states, !!opts.manual))
  let result: Awaited<ReturnType<typeof traceCreatorSource>> | null = null
  try {
    result = await traceCreatorSource(
      name,
      async (step, state) => {
        states[step - 1] = state
        if (statusId) {
          await tgCall('editMessageText', {
            chat_id: chatId,
            message_id: statusId,
            text: renderTraceProgress(name, states, !!opts.manual),
            parse_mode: 'HTML',
          })
        }
      },
      opts.video
    )
  } catch (e) {
    await store.logBotError({
      source: 'telegram_webhook',
      functionName: 'traceCreator',
      error: e,
      route: '/api/telegram/webhook',
    }).catch(() => undefined)
    console.error('[webhook] penelusuran error', redactText(errorMessage(e), 1000))
  } finally {
    await store.unlock(key).catch(() => undefined)
  }
  deleteStatus(chatId, statusId)
  store.incr('trace').catch(() => undefined)

  if (!result) {
    await sendMessage(chatId, notFound, { reply_markup: { inline_keyboard: [[TRACE_INFO_BTN]] } })
    return
  }

  const videoUrl = opts.video?.url
  const rows = traceButtons(name, result, videoUrl)
  const report = renderTraceReport(name, result, videoUrl, !!opts.manual)

  // Hanya preset yang terbukti berkaitan dengan video (atau, pada penelusuran manual, milik kreator) yang ditampilkan.
  const presetLinks = result.presets.map((p) => p.url).slice(0, 3)
  if (presetLinks.length > 0) {
    store.incr('trace_ok').catch(() => undefined)
    if (presetLinks.length === 1 && (await sendTraceCard(chatId, name, result, videoUrl, !!opts.manual, report, presetLinks[0], rows))) return
    await sendTraceMessage(chatId, report, rows)
    {
      // Tampilkan tiap preset sebagai kartu QR (sama seperti alur lain)
      const pCnt = await store.reportCounts(presetLinks).catch(() => ({}) as Record<string, number>)
      const pFav = await store.favoriteUrls(chatId, presetLinks).catch(() => new Set<string>())
      for (let i = 0; i < presetLinks.length; i++) {
        const u = presetLinks[i]
        await sendPreset(chatId, { url: u }, i + 1, presetLinks.length, name, videoUrl ?? '', pCnt[u] ?? 0, undefined, pFav.has(u)).catch(() => checkPresetLinks(chatId, u))
      }
    }
    return
  }
  const notFoundHead = opts.hadDead ? '🔁 <i>Preset awal sudah mati, jadi profil kreator ditelusuri.</i>\n\n' : ''
  await sendTraceMessage(chatId, notFoundHead + report, rows)
}

const WIB = { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Jakarta' } as const
const VIA_LABEL: Record<string, string> = { tiktok: 'TikTok', tikwm: 'TikWM', reader: 'pembaca halaman', caption: 'deskripsi video' }

// Tombol hasil penelusuran: video, profil, saluran, postingan, preset, tautan bio, dan alur.
function traceButtons(name: string, r: TraceResult, videoUrl?: string): Btn[][] {
  const rows: Btn[][] = []
  const pair = (...b: (Btn | null)[]) => {
    const row = b.filter((x): x is Btn => !!x)
    if (row.length > 0) rows.push(row)
  }
  const link = (text: string, url?: string): Btn | null => (url && urlOk(url) ? { text, url } : null)
  pair(link('▶️ Video', videoUrl), link('👤 Profil', `https://www.tiktok.com/@${name}`))
  pair(link('📢 Saluran', r.channelUrl), link('📌 Postingan', r.match?.postUrl))
  if (r.postsSource?.kind === 'youtube') pair(link('▶️ Channel YouTube', r.postsSource.url))
  if (r.postsSource?.kind === 'telegram') pair(link('✈️ Channel Telegram', r.postsSource.url.replace('/s/', '/')))
  if (r.postsSource?.kind === 'instagram') pair(link('📸 Instagram', r.postsSource.url))
  pair(link('🎞 Buka Preset', r.presets[0]?.url))
  pair(link('🔗 Link Bio', r.bioLink), link('👥 Grup WhatsApp', r.waGroupUrl))
  for (const l of r.extra.filter(urlOk).slice(0, 2)) rows.push([{ text: linkLabel(l), url: l }])
  rows.push([TRACE_INFO_BTN])
  return rows
}

// Ringkasan status tiap tahap + alasan kalau belum berhasil.
const cutText = (t: string, n: number) => (t.length > n ? t.slice(0, n - 1).trimEnd() + '…' : t)

// Jumlah pengikut dari deskripsi publik saluran ("Saluran • 11 rb pengikut • ...").
function traceFollowers(desc?: string): string | undefined {
  const m = desc?.match(/([\d.,]+\s*(?:rb|jt|k|m)?)\s*pengikut/i)
  return m ? m[1].replace(/\s+/g, ' ').trim() : undefined
}

function renderTraceReport(name: string, r: TraceResult, videoUrl: string | undefined, manual: boolean): string {
  void videoUrl
  const s = r.status
  const SN: Record<string, string> = { whatsapp: 'WhatsApp', telegram: 'Telegram', youtube: 'YouTube', web: 'Website', instagram: 'Instagram', comment: 'Komentar' }
  const sumber = r.sources.length > 0 ? r.sources.map((k) => SN[k] ?? k).join(', ') : r.via === 'caption' ? 'Video Description' : 'Tidak ditemukan'
  const n = r.presets.length
  let match = 'Not Matched'
  if (manual || !r.video) match = 'Skipped'
  else if (s.posts !== 'read') match = 'Unavailable'
  else if (r.match) match = r.match.level === 'exact' ? 'Matched' : 'Possible Match'
  const status = s.preset === 'found' ? 'Preset Found' : s.preset === 'unverified' ? 'Preset Found (Unverified)' : s.preset === 'dead' ? 'Link Inactive' : 'Preset Not Found'
  const links = n > 0 ? r.presets.map((p, i) => `${n > 1 ? `${i + 1}. ` : ''}<code>${escapeHtml(p.url)}</code>`) : ['-']
  const bar = '\u2501'.repeat(20)
  return [
    '\u256D\u2501\u2501\u2501\u3014 \u{1F50E} ZFINDER SEARCH RESULT \u3015\u2501\u2501\u2501\u256E',
    '',
    '\u3014 \u{1F3AC} VIDEO INFORMATION \u3015',
    `\u{1F464} Creator : @${escapeHtml(name)}`,
    '\u{1F4F1} Platform : TikTok',
    `\u{1F50E} Source : ${escapeHtml(sumber)}`,
    '',
    bar,
    '',
    '\u3014 \u2699\uFE0F SEARCH ANALYSIS \u3015',
    '\u{1F50D} Search Status : Completed',
    `\u{1F9E9} Match Result : ${match}`,
    `\u{1F517} Preset Detection : ${n > 0 ? 'Successful' : 'Not Found'}`,
    '',
    bar,
    '',
    '\u3014 \u{1F39E}\uFE0F ALIGHT MOTION PRESET \u3015',
    `\u2705 Status : ${status}`,
    '\u{1F4E6} Format : Alight Motion',
    '\u{1F517} Preset Link :',
    ...links,
    '',
    '\u2570' + bar + '\u256F',
  ].join('\n')
}

void (() => renderTraceReportLegacy)
function renderTraceReportLegacy(name: string, r: TraceResult, videoUrl: string | undefined, manual: boolean): string {
  const s = r.status
  const n = r.presets.length
  const L: string[] = []
  L.push(n > 0 ? '🎯 <b>PRESET DITEMUKAN</b>' : '🔎 <b>HASIL PENELUSURAN</b>')
  L.push(LINE)
  L.push(
    videoUrl && urlOk(videoUrl)
      ? `🎬 <a href="${escapeHtml(videoUrl)}">TikTok</a>  ·  👤 <b>@${escapeHtml(name)}</b>`
      : `👤 <b>@${escapeHtml(name)}</b>`
  )
  L.push('')

  // 01 · Profil
  const prof =
    s.profile === 'ok'
      ? `✅ Terbaca${r.via && r.via !== 'tiktok' ? ` (via ${VIA_LABEL[r.via] ?? r.via})` : ''}`
      : r.via === 'caption'
        ? '⚠️ Tidak terbaca, pakai deskripsi video'
        : '❌ Tidak terbaca'
  L.push(`👤 <b>Profil</b>  ${prof}`)
  if (s.bio !== 'unknown') {
    if (s.bioLink === 'none') {
      L.push(`    ╰ 🔗 ${s.bio === 'links' ? 'tautan bio bukan halaman yang bisa dibuka' : 'tanpa tautan bio'}`)
    } else {
      const shownLink = r.bioLink ? `<code>${escapeHtml(shortUrl(r.bioLink))}</code>` : 'tautan bio'
      L.push(`    ╰ 🔗 ${shownLink} ${s.bioLink === 'opened' ? '✅' : '❌ gagal dibuka'}`)
    }
  }

  // 02 · Sumber kreator (WhatsApp, Telegram, YouTube, website)
  const SRC = { whatsapp: '📢 WhatsApp', telegram: '✈️ Telegram', youtube: '▶️ YouTube', web: '🌐 Website', instagram: '📸 Instagram', comment: '💬 Komentar' } as const
  if (r.sources.length > 0) {
    L.push(`📡 <b>Sumber</b>  ✅ ${r.sources.map((k) => SRC[k].replace(/^\S+\s/, '')).join(', ')}`)
    const fol = r.channelUrl ? traceFollowers(r.channelDescription) : undefined
    const nm = r.channelUrl && r.channelName ? cutText(escapeHtml(r.channelName), 36) : ''
    if (nm || fol) L.push(`    ╰ 📢 ${[nm, fol ? `${escapeHtml(fol)} pengikut` : ''].filter(Boolean).join('  ·  ')}`)
  } else if (r.waGroupUrl) {
    L.push('📡 <b>Sumber</b>  🟡 Grup WhatsApp (isi tidak bisa dibaca otomatis)')
  } else {
    L.push(`📡 <b>Sumber</b>  ${s.profile === 'ok' || r.via === 'caption' ? '❌ Tidak ditemukan' : '➖ Dilewati'}`)
  }

  // 03 · Pencocokan video
  if (manual || !r.video) {
    L.push('🎯 <b>Video</b>  ➖ Dilewati')
  } else if (s.posts !== 'read') {
    L.push('🎯 <b>Video</b>  ❌ Postingan belum bisa dibaca')
  } else if (r.match) {
    const pct = Math.round(r.match.score * 100)
    const m = r.match
    L.push(
      `🎯 <b>Video</b>  ` +
        (m.level === 'exact' ? '✅ Cocok pasti' : m.level === 'confident' ? `✅ Cocok · ${pct}%` : `🟡 Mungkin cocok · ${pct}%`)
    )
    const bits: string[] = []
    if (m.postedAt) bits.push(`📅 ${new Date(m.postedAt).toLocaleDateString('id-ID', WIB)}`)
    if (r.postsSource) bits.push(SRC[r.postsSource.kind])
    if (bits.length > 0) L.push(`    ╰ ${bits.join('  ·  ')}`)
    if (m.ambiguous) L.push('    ╰ ⚠️ Ada postingan lain yang mirip')
  } else {
    L.push('🎯 <b>Video</b>  ❌ Tidak ada yang cocok')
    if (r.postsSource) L.push(`    ╰ 📄 ${r.postsSource.count} postingan dicek`)
  }

  // 04 · Preset
  const preset =
    s.preset === 'found'
      ? `✅ ${n} link ditemukan`
      : s.preset === 'unverified'
        ? `🟡 ${n} link ditemukan, belum pasti aktif`
        : s.preset === 'dead'
          ? '❌ Link tidak bisa dibuka'
          : s.preset === 'none'
            ? '❌ Postingan tidak memuat link preset'
            : '➖ Dilewati'
  L.push(`🎞 <b>Preset</b>  ${preset}`)
  if (r.deadPresets > 0 && n > 0) L.push(`    ╰ 🧹 ${r.deadPresets} link mati disembunyikan`)

  // Jalur penemuan preset
  const via = r.presets.find((p) => p.via)?.via
  if (via && n > 0) L.push(`    └ 📍 Ditemukan dari: ${escapeHtml(via)}`)

  // Catatan
  if (r.match?.level === 'possible' && n > 0) {
    L.push('\n⚠️ <i>Kecocokan belum pasti. Pastikan preset sesuai dengan videonya.</i>')
  }
  if (r.failure && n === 0) L.push(`\n💡 ${describeFailure(r.failure, name)}`)
  if (r.video && n === 0 && r.unmatchedPresets.length > 0) {
    L.push(`\nℹ️ <i>Ada ${r.unmatchedPresets.length} link preset di halaman kreator, tapi tidak terbukti cocok dengan video ini. Periksa sendiri lewat tombol di bawah.</i>`)
  }
  if (r.checked.length > 0 && r.failure === 'bio-link-unreachable') {
    const lines = r.checked.slice(0, 5).map((c) => `    ╰ ${c.ok ? '✅' : '❌'} <code>${escapeHtml(shortUrl(c.url))}</code>`)
    L.push(`\n🔗 <b>Tautan yang diperiksa</b>\n${lines.join('\n')}`)
  }
  // Statistik penelusuran
  if (r.checked.length > 0 || r.links.length > 0) {
    const aktif = r.presets.filter((p) => p.state === 'alive').length
    L.push(`\n📊 <i>Penelusuran: ${r.sources.length} sumber kreator · ${r.checked.length} halaman dibuka · ${r.links.length} link terbaca · ${n} preset (${aktif} aktif)</i>`)
  }
  return L.join('\n')
}

// Admin: jalankan penelusuran dan tampilkan catatan teknis tiap langkah.
async function traceDebug(base: string, chatId: number, arg: string) {
  // Bisa @username (penelusuran profil) atau link video (penelusuran penuh: komentar, kata kunci lagu/hashtag, pencocokan).
  const vurl = arg.match(/https?:\/\/\S+/i)?.[0]
  let video: VideoInfo | undefined
  let name: string | null = null
  if (vurl && !profileFromUrl(vurl)) {
    const g = guardVideoUrl(arg)
    if (!g.ok) {
      await sendMessage(chatId, g.message)
      return
    }
    // Sama seperti pencarian biasa: API pencari dulu (paham link pendek vt.tiktok.com), oEmbed hanya cadangan.
    const found = await withRetry(() => findPresets(base, g.url)).catch(() => null)
    video = found
      ? videoInfoFromApi(found.video as unknown as Record<string, unknown>, g.url)
      : ((await fetchTikTokOembed(g.url).catch(() => null)) ?? undefined)
    name = traceHandle(video?.author) ?? null
    if (!video || !name) {
      await sendMessage(chatId, '⚠️ Video tidak bisa dibaca (API pencari dan oEmbed gagal). Coba <code>/tracedebug @username</code>.')
      return
    }
  } else {
    name = parseProfileInput(arg)
  }
  if (!name) {
    await sendMessage(chatId, '⚠️ Format: <code>/tracedebug @username</code> atau <code>/tracedebug https://vt.tiktok.com/...</code>')
    return
  }
  const t0 = Date.now()
  const r = await traceCreatorSource(name, undefined, video)
  const secs = ((Date.now() - t0) / 1000).toFixed(1)
  const presetCount = splitLinks(r.links.join('\n')).preset.length
  const lines = [
    `🛠 <b>Debug penelusuran @${escapeHtml(name)}</b> (${secs} dtk)${video ? ' · mode video' : ''}`,
    `Profil: <b>${r.profile}</b>${r.via ? ` · via ${r.via}` : ''}`,
    ...[...new Set(r.diag)].map((d) => `• ${escapeHtml(d)}`),
    `Status: ${escapeHtml(JSON.stringify(r.status))}${r.failure ? ` · failure: ${r.failure}` : ''}`,
    `Link terbaca: ${r.links.length} · link preset Alight: ${presetCount}`,
  ]
  await sendMessage(chatId, lines.join('\n'))
}

type Btn = Record<string, unknown>

// Keyboard di bawah tiap preset: Buka, Salin, Favorit, dan Laporkan.
function presetKeyboard(url: string, o: { refId?: string; reported?: boolean; faved?: boolean }) {
  const row: Btn[] = [{ text: 'Buka preset', url }]
  if (url.length <= 256) row.push({ text: 'Salin', copy_text: { text: url } })
  // Tanpa refId (gagal disimpan), cukup tombol Buka/Salin.
  if (!o.refId) return { inline_keyboard: [row] }
  const refId = o.refId
  const row2: Btn[] = [
    o.faved
      ? { text: '🗑 Hapus Favorit', callback_data: `unfav:${refId}` }
      : { text: '⭐ Favorit', callback_data: `fav:${refId}` },
    o.reported
      ? { text: '✅ Sudah dilaporkan', callback_data: 'noop' }
      : { text: '🚩 Laporkan', callback_data: `rp:${refId}` },
  ]
  return { inline_keyboard: [row, row2] }
}

// Satu pesan: kartu QR + ringkasan penelusuran (dipakai bila hanya ada 1 preset)
async function sendTraceCard(
  chatId: number,
  name: string,
  r: TraceResult,
  videoUrl: string | undefined,
  manual: boolean,
  report: string,
  url: string,
  rows: Btn[][]
): Promise<boolean> {
  const s = r.status
  const D = '━━━━━━━━━━━━━━━━━━'
  const SRC_NAME: Record<string, string> = {
    whatsapp: 'WhatsApp',
    telegram: 'Telegram',
    youtube: 'YouTube',
    web: 'Website',
    instagram: 'Instagram',
    comment: 'Komentar',
  }
  const profil =
    s.profile === 'ok' ? 'Terbaca' : r.via === 'caption' ? 'Tidak terbaca, pakai deskripsi video' : 'Tidak terbaca'
  const sumber = r.sources.length > 0 ? r.sources.map((k) => SRC_NAME[k] ?? k).join(', ') : 'Tidak ditemukan'
  let video = 'Tidak ada yang cocok'
  if (manual || !r.video) video = 'Dilewati'
  else if (s.posts !== 'read') video = 'Postingan belum bisa dibaca'
  else if (r.match) {
    const pct = Math.round(r.match.score * 100)
    video = r.match.level === 'exact' ? 'Cocok pasti' : r.match.level === 'confident' ? `Cocok · ${pct}%` : `Mungkin cocok · ${pct}%`
  }
  const presetTxt = s.preset === 'unverified' ? '1 ditemukan (belum pasti aktif)' : '1 ditemukan'
  const via = r.presets.find((p) => p.via)?.via

  // Statistik diambil dari baris "Penelusuran: ..." di laporan lama
  const line = report.match(/Penelusuran:[^\n]*/)?.[0] ?? ''
  const g = (re: RegExp) => line.match(re)?.[1]
  const sumberN = g(/(\d+) sumber/)
  const linkN = g(/(\d+) link terbaca/)
  const presetN = g(/(\d+) preset/)
  const aktifN = g(/\((\d+) aktif/)
  const stat = [
    sumberN ? `${sumberN} sumber` : '',
    linkN ? `${linkN} link` : '',
    presetN ? `${presetN} preset` : '',
    aktifN ? `${aktifN} aktif` : '',
  ]
    .filter(Boolean)
    .join(' · ')

  const L: string[] = [
    '🎯 <b>PRESET DITEMUKAN</b>',
    '',
    (videoUrl && urlOk(videoUrl) ? `<a href="${escapeHtml(videoUrl)}">TikTok</a>` : 'TikTok') + ` · <b>@${escapeHtml(name)}</b>`,
    '',
    '<b>PENELUSURAN</b>',
    `- Profil: ${profil}`,
    `- Sumber: ${sumber}`,
    `- Video: ${video}`,
    `- Preset: ${presetTxt}`,
  ]
  if (via) L.push(`  └ 📍 Ditemukan dari: ${escapeHtml(via)}`)
  L.push(
    '',
    D,
    '',
    '🎞 <b>PRESET 01</b>',
    `👤 ${escapeHtml(handle(name))}`,
    `🔗 <code>${escapeHtml(url)}</code>`,
    '',
    '📱 <i>Scan QR untuk membuka di perangkat lain.</i>',
    '',
    D
  )
  if (stat) L.push('', '<b>STATISTIK</b>', stat)
  L.push('', '<i>Sumber: bio, komentar, deskripsi, dan postingan publik.</i>')
  const caption = L.join('\n')
  if (caption.length > 1000) return false

  let qr: Awaited<ReturnType<typeof makeQrPng>> | undefined
  try {
    qr = await makeQrPng(url)
  } catch {
    qr = undefined
  }
  if (!qr) return false

  const refId = await store.saveRef({ url, videoUrl: videoUrl ?? '', author: name }).catch(() => undefined)
  const faved = (await store.favoriteUrls(chatId, [url]).catch(() => new Set<string>())).has(url)
  const own = presetKeyboard(url, { refId, faved }).inline_keyboard
  const extra = rows
    .map((row) => row.filter((b) => !/Buka Preset/i.test(String(b.text))))
    .filter((row) => row.length > 0)
  const state = await tgSendPhotoFile(chatId, qr, caption, { inline_keyboard: [...own, ...extra] })
  return state !== 'fail'
}

async function sendPreset(
  chatId: number,
  p: BotPreset,
  n: number,
  total: number,
  videoAuthor: string,
  videoUrl: string,
  reports = 0,
  refId?: string,
  faved = false
) {
  const badges = [p.size, p.source === 'Dari pemilik video' ? p.source : undefined].filter(Boolean)
  const who = handle(p.author || videoAuthor) + (p.source === 'Dari komentar' ? ' · Dari komentar' : '')

  const body = [
    `🎞 <b>Preset ${n}/${total}</b>${badges.length ? '  ·  ' + escapeHtml(badges.join(' · ')) : ''}`,
    `👤 ${escapeHtml(who)}`,
    `🔗 <code>${escapeHtml(p.url)}</code>`,
    ...(reports >= store.REPORT_WARN
      ? [`⚠️ <i>Dilaporkan mati ${reports}x, mungkin sudah tidak aktif.</i>`]
      : []),
  ].join('\n')

  const id = refId ?? (await store.saveRef({ url: p.url, videoUrl, author: p.author || videoAuthor }).catch(() => undefined))
  const reply_markup = presetKeyboard(p.url, { refId: id, faved })

  // Tampilkan QR dari link preset di samping link-nya (dikirim sebagai foto + keterangan).
  // Kalau QR gagal dibuat / dikirim, jatuh kembali ke pesan teks seperti biasa.
  const caption = `${body}\n\n📱 <i>Scan QR untuk buka di perangkat lain</i>`
  if (caption.length <= 1000) {
    const qr = await makeQrPng(p.url)
    if (qr) {
      const state = await tgSendPhotoFile(chatId, qr, caption, reply_markup)
      if (state !== 'fail') return
    }
  }
  await sendMessage(chatId, body, { reply_markup })
}

// ---------- /search ----------

// sid = id pencarian. Tombol Prev/Next membawa sid, jadi pesan lama tidak salah menampilkan
// hasil dari pencarian yang lebih baru.
function renderSearchPage(query: string, items: SearchItem[], page: number, sid: string) {
  const pages = Math.max(1, Math.ceil(items.length / PAGE_SIZE))
  const cur = Math.min(Math.max(Number.isFinite(page) ? page : 0, 0), pages - 1)
  const start = cur * PAGE_SIZE

  const lines = items.slice(start, start + PAGE_SIZE).map((it, i) => {
    const title = escapeHtml(it.title.slice(0, 80))
    return `<b>${start + i + 1}.</b> <a href="${escapeAttr(it.url)}">${title}</a>\n    ╰ 👤 ${escapeHtml(handle(it.author))}  ·  ${escapeHtml(it.platform)}`
  })

  const text =
    `🔍 <b>HASIL PENCARIAN</b>\n${LINE}\n` +
    `🔎 <b>${escapeHtml(query)}</b>  ·  ${items.length} video${pages > 1 ? `  ·  📄 ${cur + 1}/${pages}` : ''}\n\n` +
    `${lines.join('\n\n')}\n\n${LINE}\n` +
    '💡 <i>Salin link video pilihanmu, lalu kirim ke sini untuk mengambil preset.</i>'

  const nav: Btn[] = []
  if (cur > 0) nav.push({ text: '⬅️ Prev', callback_data: `page:${sid}:${cur - 1}` })
  if (pages > 1) nav.push({ text: `${cur + 1}/${pages}`, callback_data: 'noop' })
  if (cur < pages - 1) nav.push({ text: 'Next ➡️', callback_data: `page:${sid}:${cur + 1}` })

  return { text, markup: { inline_keyboard: [...(nav.length ? [nav] : []), ...MENU_INLINE.inline_keyboard] } }
}

async function doSearch(base: string, chatId: number, query: string) {
  const key = `search:${chatId}:${query.trim().toLowerCase()}`.slice(0, 200)
  // Kunci dan cache dicek bersamaan: satu putaran ke database, bukan dua.
  const [got, cached] = await Promise.all([
    store.tryLock(key, 30).catch(() => true),
    store.getQueryCache(query).catch(() => null),
  ])
  if (!got) return // permintaan yang sama sedang diproses; jangan kirim hasil ganda
  try {
    await runSearch(base, chatId, query, cached)
  } finally {
    await store.unlock(key).catch(() => undefined)
  }
}

async function runSearch(base: string, chatId: number, query: string, cached: SearchItem[] | null) {
  // Statistik & indikator "mengetik" tidak ditunggu: jalan di belakang, baru ditunggu di akhir.
  const side: Promise<unknown>[] = [
    sendChatAction(chatId, 'typing').catch(() => undefined),
    store.incr('search').catch(() => undefined),
  ]
  if (chatId > 0) side.push(store.userHit(chatId, 'search').catch(() => undefined))

  // Pesan status: cuma muncul kalau memang harus nunggu API luar (bukan dari cache).
  const statusIdP = cached ? Promise.resolve(undefined) : sendStatus(chatId, '🔎 Mencari…\n⏳ Mohon tunggu sebentar')

  // Pakai cache dulu (15 menit) supaya pencarian yang sama tidak diulang ke API.
  let items = cached
  if (items) {
    side.push(store.incr('cache_hit').catch(() => undefined))
  } else {
    items = await withRetry(() => searchVideos(base, query))
    if (items.length > 0) side.push(store.setQueryCache(query, items).catch(() => undefined))
  }

  // Hasil asli mau mulai dikirim (baik kosong maupun ada) -> pesan status dihapus.
  deleteStatus(chatId, await statusIdP)

  if (items.length === 0) {
    await sendMessage(chatId, `🔍 <b>Tidak ada hasil</b>\n╰ untuk "<b>${escapeHtml(query)}</b>"\n\n💡 <i>Coba kata kunci lain.</i>`, {
      reply_markup: MENU_INLINE,
    })
    await Promise.all(side)
    return
  }

  // Halaman pertama dikirim bersamaan dengan penyimpanan hasil (untuk tombol Prev/Next).
  const sid = Math.random().toString(36).slice(2, 8)
  const view = renderSearchPage(query, items, 0, sid)
  const term = query.trim().toLowerCase().slice(0, 60)
  await Promise.all([
    store.saveSearch(chatId, query, items, sid).catch(async (e) => {
      await store.logBotError({
        source: 'telegram_webhook',
        functionName: 'saveSearch',
        error: e,
        route: '/api/telegram/webhook',
      }).catch(() => undefined)
      console.error('[webhook] gagal simpan hasil', redactText(errorMessage(e), 1000))
    }),
    sendMessage(chatId, view.text, { reply_markup: view.markup }),
    term.length >= 2 ? store.trackTrend('q', term, term).catch(() => undefined) : undefined,
    ...side,
  ])
}

// Tombol Prev / Next: ubah isi pesan yang sama, tanpa mengirim pesan baru.
// arg = "<sid>:<halaman>" (tombol lama tanpa sid: "<halaman>").
async function handleSearchPage(chatId: number, messageId: number | undefined, arg: string) {
  const parts = arg.split(':')
  const page = Number(parts.pop())
  const sid = parts[0] // undefined untuk tombol versi lama

  const cached = await store.getSearch(chatId, sid)
  if (!cached || messageId === undefined) {
    await sendMessage(chatId, '⌛ <b>Hasil pencarian kedaluwarsa</b>\n💡 Cari lagi lewat tombol Search.', {
      reply_markup: MENU_INLINE,
    })
    return
  }

  const view = renderSearchPage(cached.query, cached.items, page, sid ?? '')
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
        `🚩 <b>Laporan preset mati</b> (${r.count} laporan)\n<code>${escapeHtml(r.url)}</code>${r.videoUrl ? `\n🎬 ${escapeHtml(r.videoUrl)}` : ''}`
      ).catch(() => undefined)
    }
  }

  // Ganti tombol jadi "Sudah dilaporkan"; kalau gagal, kirim ucapan terima kasih biasa.
  const faved = (await store.favoriteUrls(chatId, [r.url]).catch(() => new Set<string>())).has(r.url)
  const edited =
    messageId !== undefined &&
    (await tgCall('editMessageReplyMarkup', {
      chat_id: chatId,
      message_id: messageId,
      reply_markup: presetKeyboard(r.url, { refId, reported: true, faved }),
    }))
  if (!edited) await sendMessage(chatId, '🚩 Terima kasih, laporan sudah diterima.')
}

// ---------- menu admin ----------

const BROADCAST_PROMPT = '📢 Ketik isi pengumuman yang mau dikirim ke semua pengguna:'

const BLOCK_PROMPT = '🚫 Ketik ID Telegram pengguna yang mau diblokir:'
const UNBLOCK_PROMPT = '✅ Ketik ID Telegram pengguna yang mau dibuka blokirnya:'
const USERINFO_PROMPT = '👤 Ketik ID Telegram pengguna yang mau dicek:'

async function adminText(): Promise<string> {
  const maint = await store.isMaintenance().catch(() => false)
  return (
    '<b>🛠 Panel Admin</b>\n' +
    `Mode perawatan: <b>${maint ? 'AKTIF 🔴' : 'mati 🟢'}</b>\n\n` +
    'Pilih menu di bawah.\n' +
    '<i>Jalan pintas: /block ID · /unblock ID · /maint on|off · /user ID · /jadwal</i>'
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
        { text: '📈 Tren 7 Hari', callback_data: 'adm:trend' },
      ],
      [
        { text: '🚩 Reports', callback_data: 'adm:reports' },
        { text: '👤 Info User', callback_data: 'adm:user' },
      ],
      [
        { text: '📢 Broadcast', callback_data: 'adm:broadcast' },
        { text: '🗓 Jadwal', callback_data: 'adm:sched' },
      ],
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
      `⭐ Favorit disimpan: <b>${o.fav_add}</b>`,
      `🧹 Preset mati terdeteksi otomatis: <b>${o.dead_auto}</b>`,
      `✅ Cek link manual: <b>${o.link_check}</b>`,
      `💬 Saran masuk: <b>${o.feedback}</b>`,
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
      `${i + 1}. <code>${escapeHtml(r.url)}</code>\n   🚩 ${r.count} laporan · ${r.videoUrl ? `<a href="${escapeAttr(r.videoUrl)}">video</a>` : 'dicek manual'}`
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
  if (action === 'trend') return showAdmin(chatId, messageId, await buildTrend())
  if (action === 'sched') return showSchedule(chatId, messageId)
  if (action.startsWith('bcx:')) {
    const ok = await store.cancelBroadcast(action.slice(4))
    return showSchedule(
      chatId,
      messageId,
      ok ? '✅ Broadcast dibatalkan.' : '⚠️ Tidak bisa dibatalkan (sedang berjalan atau sudah selesai).'
    )
  }
  if (action.startsWith('blk:')) return setBlocked(chatId, action.slice(4), true)
  if (action.startsWith('ublk:')) return setBlocked(chatId, action.slice(5), false)
  if (action === 'user') {
    await sendMessage(chatId, `${USERINFO_PROMPT}\n<i>Contoh: 123456789</i>`, {
      reply_markup: { force_reply: true, input_field_placeholder: 'ID Telegram…' },
    })
    return
  }
  if (action.startsWith('reply:')) {
    await sendMessage(chatId, `✉️ Balas ke ${action.slice(6)}:\nKetik pesan untuk pengguna ini.`, {
      reply_markup: { force_reply: true, input_field_placeholder: 'Balasanmu…' },
    })
    return
  }
  if (action === 'broadcast') {
    await sendMessage(
      chatId,
      `${BROADCAST_PROMPT}\n\n<i>• Kirim <b>foto + keterangan</b> untuk pengumuman bergambar.\n` +
        `• Tombol link: tambah baris <code>[tombol] Teks | https://link</code>\n` +
        `• Jadwal (WIB): <code>[jadwal] 20-12-2026 19:30</code> atau <code>[jadwal] +30m</code> / <code>+2j</code> / <code>+1d</code></i>`,
      { reply_markup: { force_reply: true, input_field_placeholder: 'Isi pengumuman…' } }
    )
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
  if (cmd === '/user') {
    await showUserInfo(chatId, text.replace(/^\S+\s*/, ''))
    return
  }
  if (cmd === '/jadwal') {
    await showSchedule(chatId, undefined)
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

// ---------- waktu ----------

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des']
const pad2 = (n: number) => String(n).padStart(2, '0')

// "16 Des 2026 13:20 WIB"
function fmtWIB(v: string | number): string {
  const d = new Date((typeof v === 'number' ? v : Date.parse(v)) + 7 * 3600_000)
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()} ${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())} WIB`
}

// "5 menit lalu"
function ago(v: string): string {
  const s = Math.max(0, Math.round((Date.now() - Date.parse(v)) / 1000))
  if (s < 60) return 'baru saja'
  if (s < 3600) return `${Math.floor(s / 60)} menit lalu`
  if (s < 86400) return `${Math.floor(s / 3600)} jam lalu`
  return `${Math.floor(s / 86400)} hari lalu`
}

// ---------- broadcast: foto, tombol link, jadwal ----------
//
// Admin menulis pengumuman (boleh foto + keterangan). Baris khusus:
//   [tombol] Teks tombol | https://link
//   [jadwal] 20-12-2026 19:30      (WIB)   atau   [jadwal] +30m / +2j / +1d

// "+30m" / "+2j" / "+1d" atau tanggal WIB: "2026-12-20 19:30" / "20-12-2026 19:30"
function parseSchedule(input: string): number | null {
  const t = input.trim().toLowerCase()
  const rel = t.match(/^\+\s*(\d+)\s*(m|menit|j|jam|h|d|hari)$/)
  if (rel) {
    const n = Number(rel[1])
    const u = rel[2]
    const ms = u === 'm' || u === 'menit' ? 60_000 : u === 'j' || u === 'jam' || u === 'h' ? 3_600_000 : 86_400_000
    return Date.now() + n * ms
  }
  let y: number, mo: number, d: number, h: number, mi: number
  let m = t.match(/^(\d{4})-(\d{1,2})-(\d{1,2})\s+(\d{1,2})[:.](\d{2})$/)
  if (m) {
    ;[y, mo, d, h, mi] = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4]), Number(m[5])]
  } else {
    m = t.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})\s+(\d{1,2})[:.](\d{2})$/)
    if (!m) return null
    ;[d, mo, y, h, mi] = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4]), Number(m[5])]
  }
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59) return null
  const ms = Date.UTC(y, mo - 1, d, h - 7, mi) // WIB = UTC+7
  const back = new Date(ms + 7 * 3600_000)
  return back.getUTCDate() === d ? ms : null // tolak tanggal yang tidak ada (mis. 31 Feb)
}

function parseBroadcast(input: string, photo?: string): { draft: Draft; runAt?: number } | { error: string } {
  const body: string[] = []
  let btn: { text: string; url: string } | undefined
  let when: string | undefined
  for (const line of input.split('\n')) {
    const b = line.match(/^\s*\[tombol\]\s*(.+?)\s*\|\s*(https?:\/\/\S+)\s*$/i)
    const j = line.match(/^\s*\[jadwal\]\s*(.+?)\s*$/i)
    if (b) btn = { text: b[1], url: b[2] }
    else if (j) when = j[1]
    else body.push(line)
  }

  const text = body.join('\n').trim()
  if (!text) return { error: '⚠️ Isi pengumuman kosong.' }
  const limit = photo ? 900 : 3500
  if (text.length > limit) {
    return { error: `⚠️ Pengumuman terlalu panjang (maksimal ${limit} karakter${photo ? ' untuk pengumuman bergambar' : ''}).` }
  }
  if (btn && btn.text.length > 40) return { error: '⚠️ Teks tombol terlalu panjang (maksimal 40 karakter).' }

  let runAt: number | undefined
  if (when) {
    const t = parseSchedule(when)
    if (t === null) {
      return { error: '⚠️ Format jadwal tidak dikenali. Contoh: <code>[jadwal] 20-12-2026 19:30</code> atau <code>[jadwal] +30m</code>' }
    }
    if (t < Date.now() + 60_000) return { error: '⚠️ Jadwal harus minimal 1 menit dari sekarang.' }
    if (t > Date.now() + 30 * 86_400_000) return { error: '⚠️ Jadwal maksimal 30 hari ke depan.' }
    runAt = t
  }
  return { draft: { text, photo, btnText: btn?.text, btnUrl: btn?.url }, runAt }
}

async function previewBroadcast(chatId: number, input: string, photo?: string) {
  const parsed = parseBroadcast(input, photo)
  if ('error' in parsed) {
    await sendMessage(chatId, parsed.error, { reply_markup: await adminPanel() })
    return
  }

  // Tampilkan persis seperti yang akan diterima pengguna. Sekaligus memvalidasi foto & link tombol.
  try {
    await sendDraft(chatId, parsed.draft)
  } catch (e) {
    await sendMessage(
      chatId,
      `⚠️ Preview gagal: ${escapeHtml(e instanceof Error ? e.message : 'tidak diketahui')}\nPeriksa foto dan link tombolnya.`,
      { reply_markup: await adminPanel() }
    )
    return
  }

  const users = await broadcastTargets()
  await store.setPending(chatId, JSON.stringify({ draft: parsed.draft, runAt: parsed.runAt ?? null }))
  await sendMessage(
    chatId,
    `☝️ <b>Preview pengumuman</b>\n` +
      (parsed.runAt ? `🗓 Dijadwalkan: <b>${fmtWIB(parsed.runAt)}</b>\n` : '⚡ Dikirim: <b>sekarang</b>\n') +
      `\nKirim ke <b>${users.length}</b> pengguna?`,
    {
      reply_markup: {
        inline_keyboard: [
          [
            {
              text: parsed.runAt ? `🗓 Jadwalkan (${users.length})` : `✅ Kirim ke ${users.length} pengguna`,
              callback_data: 'bc:yes',
            },
            { text: '❌ Batal', callback_data: 'bc:no' },
          ],
        ],
      },
    }
  )
}

async function handleBroadcastDecision(chatId: number, yes: boolean) {
  const raw = await store.takePending(chatId)
  if (!raw) {
    await sendMessage(chatId, '⚠️ Tidak ada pengumuman yang menunggu. Buat lagi lewat tombol 📢 Broadcast.')
    return
  }
  if (!yes) {
    await sendMessage(chatId, '❌ Pengumuman dibatalkan.', { reply_markup: await adminPanel() })
    return
  }

  let p: { draft: Draft; runAt: number | null }
  try {
    p = JSON.parse(raw) as { draft: Draft; runAt: number | null }
  } catch {
    await sendMessage(chatId, '⚠️ Data pengumuman rusak. Buat lagi lewat tombol 📢 Broadcast.')
    return
  }

  // Terjadwal: simpan saja; cron yang mengirim saat waktunya tiba.
  if (p.runAt) {
    const id = await store.createBroadcast(p.draft, p.runAt, chatId, 'pending')
    await sendMessage(
      chatId,
      `🗓 <b>Broadcast dijadwalkan</b>\nWaktu: <b>${fmtWIB(p.runAt)}</b>\nID: <code>${id}</code>\n\n` +
        '<i>Dikirim oleh cron /api/cron/sessions. Pastikan cron-job.org memanggilnya tiap 5 menit.</i>',
      { reply_markup: await adminPanel() }
    )
    return
  }

  // Langsung: kirim sekarang. Kalau waktu habis, sisanya dilanjutkan cron.
  const id = await store.createBroadcast(p.draft, Date.now(), chatId, 'running')
  await sendMessage(chatId, '⏳ Mengirim pengumuman…')
  const r = await runBroadcast(id, 45_000)
  await sendMessage(chatId, r ? summaryText(r) : '⚠️ Broadcast tidak ditemukan.', { reply_markup: await adminPanel() })
}

// Daftar broadcast yang menunggu / berjalan, dengan tombol batal.
async function showSchedule(chatId: number, messageId: number | undefined, note?: string) {
  const rows = await store.listBroadcasts(8)
  if (rows.length === 0) {
    await showAdmin(chatId, messageId, `${note ? note + '\n\n' : ''}🗓 Belum ada broadcast terjadwal.`)
    return
  }
  const lines = rows.map((b, i) => {
    const state = b.status === 'running' ? '🔄 berjalan' : b.sent > 0 ? `⏳ lanjut (terkirim ${b.sent})` : '⏳ menunggu'
    const excerpt = escapeHtml(b.payload.text.replace(/\s+/g, ' ').slice(0, 50))
    return `${i + 1}. <b>${fmtWIB(b.runAt)}</b> · ${state}\n   ${excerpt}${b.payload.photo ? ' 🖼' : ''}`
  })
  const extra: Record<string, unknown>[][] = []
  for (let i = 0; i < rows.length; i += 4) {
    extra.push(rows.slice(i, i + 4).map((b, j) => ({ text: `❌ ${i + j + 1}`, callback_data: `adm:bcx:${b.id}` })))
  }
  await showAdmin(
    chatId,
    messageId,
    `${note ? note + '\n\n' : ''}<b>🗓 Broadcast terjadwal</b>\n\n${lines.join('\n\n')}\n\n<i>Tombol ❌ membatalkan yang belum berjalan.</i>`,
    extra
  )
}

// ---------- admin: tren 7 hari, info pengguna, balas saran ----------

async function buildTrend(): Promise<string> {
  const [rows, top] = await Promise.all([store.getTrend7(), store.getTopUsers(5).catch(() => [] as store.TopUser[])])
  const pad = (v: number | string, n: number) => String(v).padStart(n)

  const header = `Tgl  ${pad('Link', 6)}${pad('Cari', 6)}${pad('Start', 6)}${pad('Err', 6)}`
  const table = rows
    .map((r) => `${r.day.slice(5)}${pad(r.find, 6)}${pad(r.search, 6)}${pad(r.start, 6)}${pad(r.error, 6)}`)
    .join('\n')

  const sumFind = rows.reduce((a, r) => a + r.find, 0)
  const sumSearch = rows.reduce((a, r) => a + r.search, 0)
  const today = rows[rows.length - 1]
  const yest = rows[rows.length - 2]
  const a = today.find + today.search
  const b = yest.find + yest.search
  const delta = b === 0 ? (a > 0 ? '▲ naik' : '—') : `${a >= b ? '▲' : '▼'} ${Math.abs(Math.round(((a - b) / b) * 100))}%`

  const topLines = top.length
    ? top.map((u, i) => {
        const who = escapeHtml(u.name || (u.username ? '@' + u.username : '') || 'Tanpa nama')
        return `${i + 1}. ${who} · <code>${u.chatId}</code>\n   🔗 ${u.finds} · 🔎 ${u.searches}`
      })
    : ['<i>Belum ada data.</i>']

  return (
    `<b>📈 Tren 7 Hari</b>\n\n<pre>${header}\n${table}</pre>\n` +
    `Total 7 hari: 🔗 <b>${sumFind}</b> · 🔎 <b>${sumSearch}</b>\n` +
    `Hari ini vs kemarin: <b>${delta}</b>\n\n` +
    `<b>🏆 Pengguna paling aktif</b>\n${topLines.join('\n')}\n\n🕒 ${nowWIB()}`
  )
}

async function showUserInfo(chatId: number, raw: string) {
  const id = Number(raw.trim())
  if (!Number.isInteger(id) || id <= 0) {
    await sendMessage(chatId, '⚠️ ID tidak valid. Kirim angka ID Telegram saja, contoh: <code>123456789</code>', {
      reply_markup: await adminPanel(),
    })
    return
  }
  const u = await store.getUserInfo(id)
  if (!u) {
    await sendMessage(chatId, `🔍 Pengguna <code>${id}</code> tidak ditemukan.`, { reply_markup: await adminPanel() })
    return
  }

  const name = [u.name, u.username ? '@' + u.username : ''].filter(Boolean).join(' · ') || '—'
  const text = [
    '<b>👤 Info Pengguna</b>',
    `ID: <code>${u.chatId}</code>`,
    `Nama: ${escapeHtml(name)}`,
    `Pertama kali: ${fmtWIB(u.firstSeen)}`,
    `Terakhir aktif: ${fmtWIB(u.lastSeen)} (${ago(u.lastSeen)})`,
    `🔗 Cari preset: <b>${u.finds}</b> · 🔎 Pencarian: <b>${u.searches}</b> · ⭐ Favorit: <b>${u.favorites}</b>`,
    `Sesi: ${u.sessionActive ? '🟢 aktif' : '⚪ tidak aktif'} · Status: ${u.blocked ? '⛔ diblokir' : '✅ normal'}`,
  ].join('\n')

  const btn = u.blocked
    ? { text: '✅ Buka Blokir', callback_data: `adm:ublk:${id}` }
    : { text: '🚫 Blokir', callback_data: `adm:blk:${id}` }
  await sendMessage(chatId, text, { reply_markup: await adminPanel([[btn]]) })
}

async function sendAdminReply(chatId: number, userId: number, text: string) {
  try {
    await sendMessage(userId, `💬 <b>Balasan dari admin</b>\n\n${escapeHtml(text)}`, { reply_markup: MENU_INLINE })
    await sendMessage(chatId, `✅ Balasan terkirim ke <code>${userId}</code>.`, { reply_markup: await adminPanel() })
  } catch (e) {
    await sendMessage(
      chatId,
      `⚠️ Balasan gagal terkirim: ${escapeHtml(e instanceof Error ? e.message : 'tidak diketahui')}`,
      { reply_markup: await adminPanel() }
    )
  }
}

// ---------- fitur pengguna: favorit, riwayat, populer, saran ----------

type View = { text: string; markup: Record<string, unknown> }

// Ubah isi pesan yang sama; kalau gagal (atau tidak ada pesan), kirim pesan baru.
async function showView(chatId: number, messageId: number | undefined, view: View) {
  const edited =
    messageId !== undefined &&
    (await tgCall('editMessageText', {
      chat_id: chatId,
      message_id: messageId,
      text: view.text,
      parse_mode: 'HTML',
      link_preview_options: { is_disabled: true },
      reply_markup: view.markup,
    }))
  if (!edited) await sendMessage(chatId, view.text, { reply_markup: view.markup })
}

// Tombol bernomor, 5 per baris.
function numberedRows(icon: string, items: { data: string }[], start = 0): Record<string, unknown>[][] {
  const rows: Record<string, unknown>[][] = []
  for (let i = 0; i < items.length; i += 5) {
    rows.push(
      items.slice(i, i + 5).map((it, j) => ({ text: `${icon} ${start + i + j + 1}`, callback_data: it.data }))
    )
  }
  return rows
}

// Baris navigasi halaman: ⬅️ Prev | 1/3 | Next ➡️
function pageNav(prefix: string, cur: number, pages: number): Record<string, unknown>[][] {
  if (pages <= 1) return []
  const nav: Record<string, unknown>[] = []
  if (cur > 0) nav.push({ text: '⬅️ Prev', callback_data: `${prefix}:${cur - 1}` })
  nav.push({ text: `${cur + 1}/${pages}`, callback_data: 'noop' })
  if (cur < pages - 1) nav.push({ text: 'Next ➡️', callback_data: `${prefix}:${cur + 1}` })
  return [nav]
}

// Layar konfirmasi sebelum menghapus semua isi daftar.
function confirmClear(label: string, total: number, yes: string, no: string): View {
  return {
    text: `⚠️ <b>Hapus semua ${label}?</b>\nAda <b>${total}</b> item. Tindakan ini tidak bisa dibatalkan.`,
    markup: {
      inline_keyboard: [
        [
          { text: '✅ Ya, hapus semua', callback_data: yes },
          { text: '↩️ Batal', callback_data: no },
        ],
      ],
    },
  }
}

async function renderFavorites(chatId: number, page = 0): Promise<View> {
  let cur = Number.isFinite(page) ? Math.max(0, Math.floor(page)) : 0
  let res = await store.listFavorites(chatId, LIST_PAGE, cur * LIST_PAGE)
  if (res.total > 0 && res.items.length === 0) {
    // Halaman ini sudah kosong (mis. setelah menghapus): pindah ke halaman terakhir.
    cur = Math.ceil(res.total / LIST_PAGE) - 1
    res = await store.listFavorites(chatId, LIST_PAGE, cur * LIST_PAGE)
  }
  const { total, items } = res
  if (total === 0) {
    return {
      text: '⭐ <b>Favorit kosong</b>\nTekan ⭐ di bawah preset untuk menyimpannya di sini.',
      markup: MENU_INLINE,
    }
  }
  const pages = Math.ceil(total / LIST_PAGE)
  const start = cur * LIST_PAGE
  const lines = items.map(
    (f, i) =>
      `${start + i + 1}. ${f.author ? escapeHtml(handle(f.author)) : 'Preset manual'} · <i>disimpan ${ago(f.at)}</i>\n<code>${escapeHtml(f.url)}</code>`
  )
  return {
    text:
      `⭐ <b>Favorit kamu</b> (${total})${pages > 1 ? ` · Hal ${cur + 1}/${pages}` : ''}\n\n${lines.join('\n\n')}\n\n` +
      '<i>Ketuk link untuk menyalin. Tombol 🗑 menghapus satu favorit.</i>',
    markup: {
      inline_keyboard: [
        ...pageNav('favpg', cur, pages),
        ...numberedRows('🗑', items.map((f) => ({ data: `favdel:${f.id}:${cur}` })), start),
        [{ text: '🗑 Hapus Semua', callback_data: 'favclr' }],
        ...MENU_INLINE.inline_keyboard,
      ],
    },
  }
}

// Tombol ⭐ di bawah preset: simpan ke favorit (tidak bisa dobel), tombol berubah jadi "Hapus Favorit".
async function handleFavorite(
  chatId: number,
  messageId: number | undefined,
  refId: string,
  reported = false
): Promise<Toast> {
  const ref = await store.getRef(refId)
  if (!ref) {
    return { text: '⚠️ Preset ini sudah terlalu lama untuk disimpan. Kirim ulang link videonya, lalu tekan ⭐ lagi.', alert: true }
  }
  const r = await store.addFavorite(chatId, ref)
  if (r === 'full') {
    return { text: '⚠️ Favorit penuh (maksimal 50). Hapus beberapa lewat menu ⭐ Favorit dulu.', alert: true }
  }
  if (r === 'added') await store.incr('fav_add').catch(() => undefined)
  if (messageId !== undefined) {
    await tgCall('editMessageReplyMarkup', {
      chat_id: chatId,
      message_id: messageId,
      reply_markup: presetKeyboard(ref.url, { refId, faved: true, reported }),
    })
  }
  return { text: r === 'added' ? '⭐ Ditambahkan ke Favorit' : 'Preset ini sudah ada di Favorit' }
}

// Tombol "Hapus Favorit" di bawah preset.
async function handleUnfavorite(
  chatId: number,
  messageId: number | undefined,
  refId: string,
  reported = false
): Promise<Toast> {
  const ref = await store.getRef(refId)
  if (!ref) {
    return { text: '⚠️ Pesan ini sudah terlalu lama. Hapus lewat menu ⭐ Favorit.', alert: true }
  }
  await store.removeFavorite(chatId, store.favIdOf(ref.url))
  if (messageId !== undefined) {
    await tgCall('editMessageReplyMarkup', {
      chat_id: chatId,
      message_id: messageId,
      reply_markup: presetKeyboard(ref.url, { refId, faved: false, reported }),
    })
  }
  return { text: '🗑 Dihapus dari Favorit' }
}

// Tombol 🗑 di halaman Favorit. Format data: "<id>:<halaman>"
async function handleFavDel(chatId: number, messageId: number | undefined, arg: string): Promise<Toast> {
  const [id, pg] = arg.split(':')
  await store.removeFavorite(chatId, id)
  await showView(chatId, messageId, await renderFavorites(chatId, Number(pg) || 0))
  return { text: '🗑 Dihapus dari Favorit' }
}

async function handleFavClear(chatId: number, messageId: number | undefined): Promise<Toast> {
  await store.clearFavorites(chatId)
  await showView(chatId, messageId, await renderFavorites(chatId))
  return { text: '🗑 Semua favorit dihapus' }
}

async function renderHistory(chatId: number, page = 0): Promise<View> {
  let cur = Number.isFinite(page) ? Math.max(0, Math.floor(page)) : 0
  let res = await store.listHistory(chatId, LIST_PAGE, cur * LIST_PAGE)
  if (res.total > 0 && res.items.length === 0) {
    cur = Math.ceil(res.total / LIST_PAGE) - 1
    res = await store.listHistory(chatId, LIST_PAGE, cur * LIST_PAGE)
  }
  const { total, items } = res
  if (total === 0) {
    return {
      text: '🕘 <b>Riwayat kosong</b>\nVideo yang pernah kamu cari presetnya akan muncul di sini.',
      markup: MENU_INLINE,
    }
  }
  const pages = Math.ceil(total / LIST_PAGE)
  const start = cur * LIST_PAGE
  const lines = items.map(
    (h, i) =>
      `${start + i + 1}. ${escapeHtml(handle(h.author))}${h.title ? ' · ' + escapeHtml(h.title.slice(0, 50)) : ''}\n` +
      `   ${h.presets} preset · <i>${ago(h.at)}</i>`
  )
  return {
    text:
      `🕘 <b>Riwayat terakhir</b> (${total})${pages > 1 ? ` · Hal ${cur + 1}/${pages}` : ''}\n\n${lines.join('\n\n')}\n\n` +
      '<i>🔁 mencari ulang presetnya · 🗑 menghapus dari riwayat.</i>',
    markup: {
      inline_keyboard: [
        ...pageNav('hpg', cur, pages),
        ...numberedRows('🔁', items.map((h) => ({ data: `hist:${h.id}` })), start),
        ...numberedRows('🗑', items.map((h) => ({ data: `histdel:${h.id}:${cur}` })), start),
        [{ text: '🗑 Hapus Semua Riwayat', callback_data: 'histclr' }],
        ...MENU_INLINE.inline_keyboard,
      ],
    },
  }
}

// Tombol 🗑 di halaman Riwayat. Format data: "<id>:<halaman>"
async function handleHistDel(chatId: number, messageId: number | undefined, arg: string): Promise<Toast> {
  const [id, pg] = arg.split(':')
  await store.removeHistory(chatId, id)
  await showView(chatId, messageId, await renderHistory(chatId, Number(pg) || 0))
  return { text: '🗑 Dihapus dari Riwayat' }
}

async function handleHistClear(chatId: number, messageId: number | undefined): Promise<Toast> {
  await store.clearHistory(chatId)
  await showView(chatId, messageId, await renderHistory(chatId))
  return { text: '🗑 Seluruh riwayat dihapus' }
}

async function renderTrending(): Promise<View> {
  const top = await store.getTrending()
  if (top.q.length === 0 && top.v.length === 0) {
    return {
      text: '🔥 <b>Populer</b>\nBelum ada data. Coba cari preset dulu, nanti yang ramai muncul di sini.',
      markup: MENU_INLINE,
    }
  }
  const parts: string[] = ['🔥 <b>Populer minggu ini</b>']
  const rows: Record<string, unknown>[][] = []
  if (top.q.length > 0) {
    parts.push(
      '\n🔎 <b>Pencarian teratas</b>\n' + top.q.map((t, i) => `${i + 1}. ${escapeHtml(t.label)} · ${t.hits}×`).join('\n')
    )
    rows.push(...numberedRows('🔎', top.q.map((_, i) => ({ data: `pq:${i}` }))))
  }
  if (top.v.length > 0) {
    parts.push(
      '\n🎬 <b>Video teratas</b>\n' + top.v.map((t, i) => `${i + 1}. ${escapeHtml(t.label)} · ${t.hits}×`).join('\n')
    )
    rows.push(...numberedRows('🎬', top.v.map((_, i) => ({ data: `pv:${i}` }))))
  }
  parts.push('\n<i>Ketuk nomor di bawah untuk langsung membukanya.</i>')
  return { text: parts.join('\n'), markup: { inline_keyboard: [...rows, ...MENU_INLINE.inline_keyboard] } }
}

async function handleTrendPick(base: string, chatId: number, kind: 'q' | 'v', idx: number) {
  const top = await store.getTrending()
  const item = (kind === 'q' ? top.q : top.v)[idx]
  if (!item) {
    await sendMessage(chatId, '⌛ Daftar populer sudah berubah. Buka lagi lewat menu 🔥 Populer.', { reply_markup: MENU_INLINE })
    return
  }
  if (kind === 'q') await doSearch(base, chatId, item.term)
  else if (item.url) await doFind(base, chatId, item.url)
}

// Saran dari pengguna: diteruskan ke semua admin (maks. 1 kali per menit per pengguna).
async function submitFeedback(chatId: number, raw: string) {
  const msg = raw.trim()
  if (ADMIN_IDS.size === 0) {
    await sendMessage(chatId, '⚠️ Fitur saran belum aktif.', { reply_markup: MENU_INLINE })
    return
  }
  if (msg.length < 5) {
    await sendMessage(chatId, '⚠️ Saran terlalu singkat. Ceritakan sedikit lebih detail ya.')
    return
  }
  if (msg.length > 800) {
    await sendMessage(chatId, '⚠️ Saran terlalu panjang (maksimal 800 karakter).')
    return
  }
  if (!(await store.tryLock(`saran:${chatId}`, 60).catch(() => true))) {
    await sendMessage(chatId, '⏳ Tunggu sebentar sebelum mengirim saran lagi.')
    return
  }

  const u = await store.getUserInfo(chatId).catch(() => null)
  const who = [u?.name, u?.username ? '@' + u.username : ''].filter(Boolean).join(' · ') || '—'
  const card =
    `💬 <b>Saran baru</b>\nDari: <code>${chatId}</code> · ${escapeHtml(who)}\n\n${escapeHtml(msg)}`
  await Promise.all(
    [...ADMIN_IDS].map((adminId) =>
      sendMessage(adminId, card, {
        reply_markup: { inline_keyboard: [[{ text: '✉️ Balas', callback_data: `adm:reply:${chatId}` }]] },
      }).catch(() => undefined)
    )
  )
  await store.incr('feedback').catch(() => undefined)
  await sendMessage(chatId, '✅ Terima kasih! Saranmu sudah dikirim ke admin.', { reply_markup: MENU_INLINE })
}

// ---------- cek link preset manual ----------

const HTTP_TEXT: Record<number, string> = {
  200: 'OK',
  201: 'Created',
  202: 'Accepted',
  204: 'No Content',
  301: 'Moved Permanently',
  302: 'Found',
  400: 'Bad Request',
  401: 'Unauthorized',
  403: 'Forbidden',
  404: 'Not Found',
  410: 'Gone',
  429: 'Too Many Requests',
  500: 'Internal Server Error',
  502: 'Bad Gateway',
  503: 'Service Unavailable',
  504: 'Gateway Timeout',
}

// Satu blok hasil analisis untuk satu link.
function renderLinkAnalysis(r: LinkCheck, reported: number, seq?: { n: number; total: number }): string {
  const [dot, status] =
    r.state === 'alive'
      ? ['🟢', 'LINK AKTIF']
      : r.state === 'dead'
        ? ['🔴', 'LINK MATI']
        : ['🟡', 'TIDAK DAPAT DIPASTIKAN']
  const http = r.status ? `${r.status}${HTTP_TEXT[r.status] ? ' ' + HTTP_TEXT[r.status] : ''}` : 'Tidak ada respons'

  const detail =
    r.state === 'alive'
      ? [
          '✅ Link berhasil memberikan respons dari server.',
          '⚠️ Status aktif belum menjamin preset dapat dibuka atau digunakan dengan normal.',
        ]
      : r.state === 'dead'
        ? [
            '❌ Server menyatakan link ini tidak ditemukan.',
            '💡 Preset kemungkinan sudah dihapus oleh pemiliknya. Coba cari preset lain dari video yang sama.',
          ]
        : [
            `⚠️ Pemeriksaan tidak konklusif${r.reason ? `: ${escapeHtml(r.reason)}` : ''}.`,
            '💡 Coba buka link secara manual lewat aplikasi Alight Motion.',
          ]

  const report =
    reported > 0
      ? [
          `┃ ⚠️ Laporan link tidak berfungsi: <b>${reported} kali</b>`,
          '┃ 👥 Dilaporkan oleh pengguna ZFinder.',
          '┃ 📊 Perlu diperiksa kembali secara manual.',
        ]
      : ['┃ ✅ Belum ada laporan link tidak berfungsi.', '┃ 👥 Belum ada pengguna ZFinder yang melaporkan link ini.']

  return [
    ...(seq ? [`🔢 <b>LINK ${seq.n} DARI ${seq.total}</b>\n`] : []),
    '📋 <b>INFORMASI PEMERIKSAAN</b>',
    '',
    `${dot} <b>Status</b> : ${status}`,
    `📡 <b>HTTP Status</b> : <code>${escapeHtml(http)}</code>`,
    '🌐 <b>Platform</b> : Alight Motion',
    '',
    '🔗 <b>LINK PRESET</b>',
    `└ <code>${escapeHtml(r.url)}</code>`,
    '',
    '━━━━━━━━━━━━━━━━━━',
    '',
    '🚨 <b>USER REPORT</b>',
    ...report,
    '',
    '━━━━━━━━━━━━━━━━━━',
    '',
    '🛡️ <b>DETAIL STATUS</b>',
    ...detail,
  ].join('\n')
}

async function checkPresetLinks(chatId: number, text: string) {
  const { preset, other } = splitLinks(text)
  if (preset.length === 0) {
    await sendMessage(
      chatId,
      '⚠️ Tidak ada link preset Alight Motion di pesan itu.\n' +
        '<i>Link harus dari alightcreative.com atau alightmotion.com. ' +
        (other.length > 0
          ? 'Untuk link video TikTok / Instagram, kirim langsung tanpa /cek.'
          : 'Contoh: https://alightcreative.com/am/share/…') +
        '</i>',
      { reply_markup: MENU_INLINE }
    )
    return
  }

  await sendChatAction(chatId, 'typing').catch(() => undefined)
  const statusId = await sendStatus(
    chatId,
    preset.length > 1 ? `🔍 Sedang mengecek ${preset.length} link preset, tunggu sebentar ya...` : '🔍 Sedang mengecek link preset-nya, tunggu sebentar ya...'
  )
  const [results, counts] = await Promise.all([
    Promise.all(preset.map((u) => checkLink(u))),
    store.reportCounts(preset).catch(() => ({}) as Record<string, number>),
  ])
  deleteStatus(chatId, statusId)
  await store.incr('link_check').catch(() => undefined)

  const blocks = results.map((r, i) =>
    renderLinkAnalysis(r, counts[r.url] ?? 0, results.length > 1 ? { n: i + 1, total: results.length } : undefined)
  )
  const note = other.length > 0 ? '\n\nℹ️ <i>Link selain Alight Motion tidak ikut dicek.</i>' : ''
  const wrap = (inner: string) =>
    `╭━━━ 🔎 <b>PRESET LINK ANALYSIS</b> ━━━╮\n\n${inner}${note}\n\n╰━━━━━━━━━━━━━━━━━━━━╯`
  const body = wrap(blocks.join('\n\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n\n'))

  // Terlalu panjang untuk satu pesan Telegram (maks. 4096 karakter): kirim satu pesan per link.
  if (body.length > 3800) {
    for (let i = 0; i < blocks.length; i++) {
      await sendMessage(chatId, wrap(blocks[i]), i === blocks.length - 1 ? { reply_markup: MENU_INLINE } : undefined)
    }
    return
  }

  // Satu link yang belum mati: beri tombol Buka / Salin / Favorit / Laporkan seperti hasil pencarian biasa.
  if (results.length === 1 && results[0].state !== 'dead') {
    const refId = await store.saveRef({ url: results[0].url, videoUrl: '', author: '' }).catch(() => undefined)
    const faved = (await store.favoriteUrls(chatId, [results[0].url]).catch(() => new Set<string>())).has(results[0].url)
    await sendMessage(chatId, body, { reply_markup: presetKeyboard(results[0].url, { refId, faved }) })
    return
  }
  await sendMessage(chatId, body, { reply_markup: MENU_INLINE })
}
