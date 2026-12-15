// app/api/telegram/webhook/route.ts
import { NextResponse } from 'next/server'
import { findPresets, searchVideos, type BotPreset } from '@/lib/zfinder-api'
import {
  sendMessage,
  sendChatAction,
  answerCallbackQuery,
  escapeHtml,
  type TgUpdate,
} from '@/lib/telegram'

export const runtime = 'nodejs'
export const maxDuration = 60

const START_TEXT = `<b>🤖 ZFinder Bot</b>
Cari link preset Alight Motion dari video TikTok / Instagram.

✅ <b>Sesi dimulai.</b> Sesi berhenti otomatis kalau 30 menit tidak dipakai.

Kirim link video langsung, atau tekan tombol di bawah.`

const BOT_HELP = `<b>🤖 ZFinder Bot</b>
Cari link preset Alight Motion dari video TikTok / Instagram.

<b>Link</b> : tempel link video untuk ambil preset
<b>Cari</b> : cari video lewat judul lagu
<b>Bantuan</b> : tampilkan bantuan ini
<b>Stop</b> : hentikan sesi

<i>Sesi berhenti otomatis setelah 30 menit tidak dipakai. Tekan Start untuk memulai lagi.</i>
<i>Preset hanya bisa ditemukan kalau pembuat video mencantumkan link-nya di deskripsi atau komentar.</i>`

const SEARCH_PROMPT = '🔎 Ketik judul lagu yang mau dicari:'

const INACTIVE_TEXT =
  '⏸ <b>Sesi tidak aktif.</b>\nBot berhenti karena tidak dipakai selama 30 menit (atau kamu belum memulai).\n\nTekan <b>Start</b> untuk memulai lagi.'

// Tombol Start (dipakai saat sesi belum / tidak aktif)
const START_INLINE = {
  inline_keyboard: [[{ text: '▶️ Start', callback_data: 'session:start' }]],
}

// Menu tombol teks + tombol Stop, menempel di pesan bot.
const MENU_INLINE = {
  inline_keyboard: [
    [
      { text: '🔗 Link', callback_data: 'menu:link' },
      { text: '🔎 Search', callback_data: 'menu:search' },
      { text: '❓ Help', callback_data: 'menu:help' },
    ],
    [{ text: '⏹ Stop', callback_data: 'session:stop' }],
  ],
}

// Tombol ikon versi lama (keyboard di bawah kolom ketik).
const LEGACY_ICONS = ['🔗', '🔎', '❓']

const MAX_PRESETS = 6

// ---------- sesi ----------
//
// Sesi per chat. Aktif sejak user menekan Start (atau /start), dan otomatis
// dianggap berhenti kalau tidak ada aktivitas selama SESSION_TTL.
// Pengecekan dilakukan saat ada pesan masuk (tanpa timer), jadi aman di serverless.
//
// CATATAN: Map di memori hanya hidup selama instance serverless-nya hidup.
// Untuk produksi (Vercel dll.), ganti isi 4 fungsi di bawah dengan Redis/KV
// (mis. Upstash: SET session:<chatId> 1 EX 1800 — TTL otomatis 30 menit).

const SESSION_TTL = 30 * 60_000

const g = globalThis as unknown as {
  __zfSessions?: Map<number, number> // chatId -> waktu aktivitas terakhir
  __zfNotified?: Set<number> // chat yang sudah diberi tahu "sesi tidak aktif"
}
const sessions = (g.__zfSessions ??= new Map())
const notified = (g.__zfNotified ??= new Set())

async function startSession(chatId: number) {
  sessions.set(chatId, Date.now())
  notified.delete(chatId)
}

async function stopSession(chatId: number) {
  sessions.delete(chatId)
  notified.add(chatId) // sudah ditampilkan pesan berhenti, jangan spam lagi
}

// Mengembalikan true kalau sesi aktif, sekaligus memperpanjang masa aktifnya.
async function touchSession(chatId: number): Promise<boolean> {
  const now = Date.now()
  const last = sessions.get(chatId)
  if (last !== undefined && now - last < SESSION_TTL) {
    sessions.set(chatId, now)
    return true
  }
  sessions.delete(chatId)
  // bersihkan sesi kedaluwarsa lain
  for (const [k, t] of sessions) if (now - t >= SESSION_TTL) sessions.delete(k)
  return false
}

// Bot "mati": hanya memberi tahu satu kali, setelah itu diam sampai Start ditekan.
async function notifyInactive(chatId: number) {
  if (notified.has(chatId)) return
  notified.add(chatId)
  await sendMessage(chatId, INACTIVE_TEXT, { reply_markup: START_INLINE })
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
    await answerCallbackQuery(cb.id)
    if (cbChatId !== undefined) {
      try {
        await handleCallback(cbChatId, cb.data)
      } catch {
        /* abaikan */
      }
    }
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
    await handleMessage(base, chatId, text, isPrivate, msg.reply_to_message?.text)
  } catch (e) {
    await sendMessage(
      chatId,
      `❌ ${escapeHtml(e instanceof Error ? e.message : 'Terjadi kesalahan sistem')}`
    ).catch(() => undefined)
  }

  return NextResponse.json({ ok: true })
}

async function handleCallback(chatId: number, data?: string) {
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

  // Tombol menu lain: hanya jalan kalau sesi masih aktif
  if (!(await touchSession(chatId))) {
    await notifyInactive(chatId)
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
      signal: AbortSignal.timeout(20_000),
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
      signal: AbortSignal.timeout(20_000),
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

async function doFind(base: string, chatId: number, videoUrl: string) {
  await sendChatAction(chatId, 'typing')
  const { video, presets } = await findPresets(base, videoUrl)

  const lines = [
    `🎬 <b>${escapeHtml(handle(video.author))}</b>`,
    `👁 ${fmtNum(video.views)} · ❤️ ${fmtNum(video.likes)} · 💬 ${fmtNum(video.comments)}`,
  ]
  if (video.musicTitle) lines.push(`🎵 ${escapeHtml(video.musicTitle)}`)
  await sendVideoInfo(chatId, lines.join('\n'), videoUrl, video as unknown as Record<string, unknown>)

  if (presets.length === 0) {
    await sendMessage(
      chatId,
      '❌ Preset tidak ditemukan untuk video ini.\n<i>Preset hanya bisa ditemukan kalau pembuat video mencantumkan link-nya di deskripsi atau komentar.</i>'
    )
    return
  }

  const shown = presets.slice(0, MAX_PRESETS)
  for (let i = 0; i < shown.length; i++) {
    await sendPreset(chatId, shown[i], i + 1, presets.length, video.author)
  }
  if (presets.length > shown.length) {
    await sendMessage(chatId, `… dan ${presets.length - shown.length} preset lainnya. Buka lewat website ZFinder untuk melihat semuanya.`)
  }
}

async function sendPreset(
  chatId: number,
  p: BotPreset,
  n: number,
  total: number,
  videoAuthor: string
) {
  const badges = [p.size, p.source === 'Dari pemilik video' ? p.source : undefined].filter(Boolean)
  const who = handle(p.author || videoAuthor) + (p.source === 'Dari komentar' ? ' · Dari komentar' : '')

  const body = [
    `<b>Preset ${n}/${total}</b>${badges.length ? '  ·  ' + escapeHtml(badges.join(' · ')) : ''}`,
    escapeHtml(who),
    `<code>${escapeHtml(p.url)}</code>`,
  ].join('\n')

  const buttons: Record<string, unknown>[] = [{ text: 'Buka preset', url: p.url }]
  if (p.url.length <= 256) buttons.push({ text: 'Salin', copy_text: { text: p.url } })

  await sendMessage(chatId, body, { reply_markup: { inline_keyboard: [buttons] } })
}

// ---------- /search ----------

async function doSearch(base: string, chatId: number, query: string) {
  await sendChatAction(chatId, 'typing')
  const items = await searchVideos(base, query)

  if (items.length === 0) {
    await sendMessage(chatId, `🔍 Tidak ada hasil untuk "<b>${escapeHtml(query)}</b>".`, {
      reply_markup: MENU_INLINE,
    })
    return
  }

  const lines = items.slice(0, 8).map((it, i) => {
    const title = escapeHtml(it.title.slice(0, 80))
    return `${i + 1}. <a href="${escapeAttr(it.url)}">${title}</a>\n   ${escapeHtml(handle(it.author))} · ${escapeHtml(it.platform)}`
  })

  await sendMessage(
    chatId,
    `<b>🔍 Hasil: ${escapeHtml(query)}</b> (${items.length})\n\n${lines.join('\n\n')}\n\n` +
      '<i>Salin link video yang kamu mau, lalu kirim ke sini untuk mengambil preset-nya.</i>',
    { reply_markup: MENU_INLINE }
  )
}
