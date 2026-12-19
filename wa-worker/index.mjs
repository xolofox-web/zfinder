// wa-worker/index.mjs
// Pembaca Saluran WhatsApp untuk ZFinder. Jalan terus di HP Android lama lewat Termux.
//
// Alur:
//   bot (Vercel) menemukan tautan saluran -> mendaftarkannya ke tabel wa_channels (status 'pending')
//   -> worker ini mengikuti saluran dengan nomor WhatsApp khusus -> menyimpan postingan terbaru
//   ke wa_channel_posts -> bot membacanya sebagai sumber pencocokan video (lib/trace-store.ts).
//
// Hanya membaca. Worker tidak pernah mengirim pesan, bereaksi, atau memposting apa pun.
import * as baileys from '@whiskeysockets/baileys'
import { createClient } from '@supabase/supabase-js'
import pino from 'pino'
import fs from 'node:fs'

// ---------- kunci: hanya satu worker per folder ----------
// Dua worker memakai nomor yang sama akan saling menendang (kode 440) tanpa henti.
const LOCK = '.worker.lock'
try {
  const old = Number(fs.readFileSync(LOCK, 'utf8'))
  if (old && old !== process.pid) {
    try {
      process.kill(old, 0) // 0 = cek saja, proses masih hidup?
      console.error(`Worker lain sudah jalan (PID ${old}). Hentikan dulu: sh zf.sh stop`)
      process.exit(3)
    } catch (e) {
      if (e?.code === 'EPERM') process.exit(3)
    }
  }
} catch {}
fs.writeFileSync(LOCK, String(process.pid))
const unlock = () => {
  try {
    if (Number(fs.readFileSync(LOCK, 'utf8')) === process.pid) fs.unlinkSync(LOCK)
  } catch {}
}
process.on('exit', unlock)
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => process.exit(0))

// ---------- konfigurasi ----------
const { SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, WA_PHONE } = process.env
const POLL_MIN = Math.max(1, Number(process.env.POLL_MIN ?? 3)) // jeda baca ulang tiap saluran (menit)
const FETCH_COUNT = Math.max(5, Math.min(Number(process.env.FETCH_COUNT ?? 30), 100)) // postingan per pembacaan
const RETRY_ERROR_MIN = 10

if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
  console.error('SUPABASE_URL dan SUPABASE_SERVICE_ROLE_KEY wajib diisi di .env')
  process.exit(1)
}

const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a)
let replaced = 0
let stale = 0 // pembacaan saluran yang tidak dibalas WhatsApp, berturut-turut
const hard = (p, ms, what) =>
  Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(`Timed out: ${what} tidak selesai dalam ${ms / 1000} dtk`)), ms))])
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const sb = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } })

// Baileys bisa terekspor sebagai ESM atau CJS tergantung versi; ambil yang berfungsi.
const lib = { ...(baileys.default && typeof baileys.default === 'object' ? baileys.default : {}), ...baileys }
const makeWASocket = [baileys.default?.default, baileys.default, baileys.makeWASocket, lib.makeWASocket].find((x) => typeof x === 'function')
const { useMultiFileAuthState, DisconnectReason, fetchLatestBaileysVersion, Browsers } = lib

// ---------- sidik visual (dHash, format sama dengan lib/trace-match.ts) ----------
let jimpP
const loadJimp = () =>
  (jimpP ??= import('jimp')
    .then((m) => [m.default, m.default?.default, m].find((x) => typeof x?.read === 'function') ?? null)
    .catch(() => null))

async function dhash(buf) {
  try {
    const Jimp = await loadJimp()
    if (!Jimp || !buf?.length) return null
    const img = await Jimp.read(buf)
    img.greyscale().resize(9, 8)
    const d = img.bitmap.data // RGBA
    let bits = ''
    for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) bits += d[(y * 9 + x) * 4] > d[(y * 9 + x + 1) * 4] ? '1' : '0'
    let hex = ''
    for (let i = 0; i < 64; i += 4) hex += parseInt(bits.slice(i, i + 4), 2).toString(16)
    return hex
  } catch {
    return null
  }
}

// ---------- mengubah pesan saluran menjadi baris tabel ----------
const toNum = (v) => (typeof v === 'number' ? v : v && typeof v.toNumber === 'function' ? v.toNumber() : Number(v))
const unwrap = (m) => m?.ephemeralMessage?.message ?? m?.viewOnceMessage?.message ?? m?.documentWithCaptionMessage?.message ?? m
const URL_RE = /https?:\/\/[^\s"'<>)\]]+/gi

async function toRow(code, item) {
  // Hasil newsletterFetchMessages: { server_id, views, reactions, message: WebMessageInfo }
  const info = item?.message && (item.message.message || item.message.key) ? item.message : item
  const c = unwrap(info?.message)
  if (!c) return null
  const media = c.videoMessage ?? c.imageMessage
  const text = String(c.conversation || c.extendedTextMessage?.text || media?.caption || c.documentMessage?.caption || '').trim()
  if (!text && !media) return null

  const serverId = item?.server_id ?? info?.key?.server_id
  const messageId = String(serverId ?? info?.key?.id ?? '')
  if (!messageId) return null

  const ts = toNum(info?.messageTimestamp)
  const links = [...new Set((text.match(URL_RE) ?? []).map((u) => u.replace(/[.,;!?]+$/, '')))]
  let thumb = media?.jpegThumbnail
  if (typeof thumb === 'string') thumb = Buffer.from(thumb, 'base64')
  else if (thumb) thumb = Buffer.from(thumb)

  return {
    channel_code: code,
    message_id: messageId,
    post_url: serverId ? `https://whatsapp.com/channel/${code}/${serverId}` : null,
    text,
    links,
    thumb_hash: thumb ? await dhash(thumb) : null,
    has_video: !!c.videoMessage,
    posted_at: Number.isFinite(ts) && ts > 0 ? new Date(ts * 1000).toISOString() : null,
  }
}

// ---------- state ----------
let sock = null
let online = false
let ticking = false
let timer = null
const jidToCode = new Map()
const liveTimers = new Map()

// ---------- operasi saluran ----------
async function fetchRecentLama(code, jid) {
  // Bentuk argumen newsletterFetchMessages berbeda antarversi Baileys: coba beberapa.
  const attempts = [
    () => sock.newsletterFetchMessages('jid', jid, FETCH_COUNT),
    () => sock.newsletterFetchMessages('invite', code, FETCH_COUNT),
  ]
  let lastErr
  for (const run of attempts) {
    try {
      const r = await run()
      if (Array.isArray(r)) return r
    } catch (e) {
      lastErr = e
    }
  }
  throw lastErr ?? new Error('newsletterFetchMessages tidak mengembalikan daftar postingan')
}

async function pollChannel(code, jid) {
  const items = await fetchRecent(code, jid)
  const byId = new Map()
  for (const it of items) {
    const row = await toRow(code, it)
    if (row) byId.set(row.message_id, row)
  }
  const rows = [...byId.values()]
  if (rows.length > 0) {
    const { error } = await sb.from('wa_channel_posts').upsert(rows, { onConflict: 'channel_code,message_id' })
    if (error) throw new Error(`Supabase: ${error.message}`)
  }
  await sb.from('wa_channels').update({ status: 'active', error: null, last_synced_at: new Date().toISOString() }).eq('code', code)
  // Langganan pembaruan langsung kadaluarsa sendiri; perbarui tiap pembacaan (gagal pun tidak masalah, polling tetap jalan).
  sock.subscribeNewsletterUpdates?.(jid)?.catch?.(() => undefined)
  return rows.length
}

async function activate(row) {
  await sb.from('wa_channels').update({ last_tried_at: new Date().toISOString() }).eq('code', row.code)
  const meta = await sock.newsletterMetadata('invite', row.code)
  const jid = meta?.id
  if (!jid) throw new Error('saluran tidak ditemukan (tautan salah, atau saluran sudah dihapus)')
  try {
    await sock.newsletterFollow(jid)
  } catch (e) {
    log(`follow ${row.code}: ${e?.message ?? e} (dilanjutkan)`)
  }
  await sb.from('wa_channels').update({ jid, name: (meta.name ?? meta.thread_metadata?.name?.text) ?? null, description: (meta.description ?? meta.thread_metadata?.description?.text) ?? null }).eq('code', row.code)
  jidToCode.set(jid, row.code)
  const n = await pollChannel(row.code, jid)
  log(`saluran "${(meta.name ?? meta.thread_metadata?.name?.text) ?? row.code}" aktif, ${n} postingan disimpan`)
}

async function markError(code, e) {
  const msg = String(e?.message ?? e).slice(0, 300)
  log(`saluran ${code} gagal: ${msg}`)
  await sb.from('wa_channels').update({ status: 'error', error: msg, last_tried_at: new Date().toISOString() }).eq('code', code)
}

async function tick() {
  if (!online || ticking) return
  ticking = true
  try {
    const { data: rows, error } = await sb.from('wa_channels').select('code,jid,status,last_tried_at,last_synced_at')
    if (error) throw new Error(error.message)
    const now = Date.now()
    for (const r of rows ?? []) {
      if (!online) break
      try {
        if (r.jid) jidToCode.set(r.jid, r.code)
        if (!r.jid || r.status === 'pending') {
          log(`membuka saluran ${r.code}...`)
          await hard(activate(r), 90_000, 'membuka saluran')
          stale = 0
        } else if (r.status === 'error') {
          if (now - Date.parse(r.last_tried_at ?? 0) >= RETRY_ERROR_MIN * 60_000) {
            log(`mencoba lagi saluran ${r.code}...`)
            await hard(activate(r), 90_000, 'membuka saluran')
            stale = 0
          }
        } else if (now - Date.parse(r.last_synced_at ?? 0) >= POLL_MIN * 60_000) {
          const n = await hard(pollChannel(r.code, r.jid), 90_000, 'membaca saluran')
          log(`saluran ${r.code}: ${n} postingan dibaca`)
          stale = 0
        }
      } catch (e) {
        if (/timed out|connection closed/i.test(String(e?.message ?? e))) {
          // Koneksi WhatsApp macet (tersambung tapi tidak membalas). Jangan tandai saluran rusak;
          // setelah 2 kali berturut-turut, mulai ulang proses supaya koneksinya baru.
          stale++
          log(`saluran ${r.code}: tidak ada balasan dari WhatsApp (${stale}/2)`)
          if (stale >= 2) {
            log('Koneksi macet, memulai ulang worker...')
            process.exit(1)
          }
        } else {
          await markError(r.code, e)
        }
      }
      await sleep(1500) // pelan-pelan antar saluran
    }
  } catch (e) {
    log('tick gagal:', e?.message ?? e)
  } finally {
    ticking = false
  }
}

// ---------- koneksi WhatsApp ----------
async function connect() {
  const { state, saveCreds } = await useMultiFileAuthState('auth')
  let version
  try {
    ;({ version } = await fetchLatestBaileysVersion())
  } catch {
    /* pakai versi bawaan library */
  }
  const s = makeWASocket({
    version,
    auth: state,
    logger: pino({ level: 'silent' }),
    browser: Browsers.ubuntu('Chrome'),
    markOnlineOnConnect: false,
    keepAliveIntervalMs: 25_000,
    defaultQueryTimeoutMs: 45_000,
    syncFullHistory: false,
    generateHighQualityLinkPreview: false,
  })
  sock = s
  s.ev.on('creds.update', saveCreds)

  // Login pertama lewat kode tautan (bisa dari HP yang sama, tanpa scan QR).
  if (!state.creds.registered) {
    const phone = String(WA_PHONE ?? '').replace(/\D/g, '')
    if (!phone) {
      console.error('Login pertama butuh WA_PHONE di .env (nomor lengkap dengan kode negara, mis. 62812xxxxxxx)')
      process.exit(1)
    }
    setTimeout(async () => {
      try {
        const code = await s.requestPairingCode(phone)
        log(`KODE TAUTAN: ${code}`)
        log('WhatsApp > Perangkat tertaut > Tautkan perangkat > Tautkan dengan nomor telepon, lalu masukkan kode di atas.')
      } catch (e) {
        log('gagal meminta kode tautan:', e?.message ?? e)
      }
    }, 3000)
  }

  s.ev.on('connection.update', ({ connection, lastDisconnect }) => {
    if (connection === 'open') {
      online = true
      replaced = 0
      log('tersambung ke WhatsApp')
      if (!timer) timer = setInterval(tick, 30_000)
      tick()
    }
    if (connection === 'close') {
      online = false
      const status = lastDisconnect?.error?.output?.statusCode
      if (status === DisconnectReason.loggedOut) {
        log('Perangkat dikeluarkan dari WhatsApp. Hapus folder auth/ lalu login ulang.')
        process.exit(2)
      }
      if (status === 440) {
        // Sesi diambil perangkat/worker lain dengan nomor yang sama. Menyambung ulang hanya memperparah.
        replaced++
        if (replaced >= 3) {
          log('Sesi diambil worker/perangkat lain (440) 3x berturut-turut. Pastikan hanya SATU worker yang jalan (sh zf.sh stop), lalu jalankan lagi.')
          process.exit(3)
        }
        log(`koneksi putus (440), coba lagi ${replaced}/3 dalam 15 detik...`)
        setTimeout(() => connect().catch((e) => log('connect gagal:', e?.message ?? e)), 15_000)
        return
      }
      log(`koneksi putus (${status ?? '?'}), menyambung ulang...`)
      setTimeout(() => connect().catch((e) => log('connect gagal:', e?.message ?? e)), 3000)
    }
  })

  // Ada postingan baru: baca ulang saluran itu sebentar lagi (jalur pembacaan tetap satu, supaya tidak ganda).
  s.ev.on('messages.upsert', ({ messages }) => {
    for (const m of messages ?? []) {
      const jid = m?.key?.remoteJid
      if (!jid?.endsWith('@newsletter')) continue
      const code = jidToCode.get(jid)
      if (!code || liveTimers.has(code)) continue
      liveTimers.set(
        code,
        setTimeout(async () => {
          liveTimers.delete(code)
          try {
            await pollChannel(code, jid)
          } catch (e) {
            log(`baca ulang ${code} gagal:`, e?.message ?? e)
          }
        }, 5000)
      )
    }
  })
}

process.on('unhandledRejection', (e) => log('unhandledRejection:', e?.message ?? e))
process.on('uncaughtException', (e) => log('uncaughtException:', e?.message ?? e))
connect().catch((e) => {
  console.error('gagal memulai:', e)
  process.exit(1)
})

// Baileys 7.x: newsletterFetchMessages sekarang mengirim "message_updates" (view/reaksi), bukan isi postingan.
// Pakai stanza "messages" langsung, lalu urai sendiri.
async function fetchRecent(code, jid) {
  const res = await sock.query({
    tag: 'iq',
    attrs: { id: 'zf' + Math.random().toString(36).slice(2, 8), type: 'get', xmlns: 'newsletter', to: 's.whatsapp.net' },
    content: [{ tag: 'messages', attrs: { type: 'jid', jid, count: String(FETCH_COUNT) } }]
  })
  const box = lib.getBinaryNodeChild(res, 'messages')
  return lib.getAllBinaryNodeChildren(box).map((n) => {
    const pt = lib.getBinaryNodeChild(n, 'plaintext')
    let message
    try { if (pt?.content) message = lib.proto.Message.decode(pt.content) } catch (e) { message = undefined }
    return {
      server_id: n.attrs.server_id,
      views: Number(lib.getBinaryNodeChild(n, 'views_count')?.attrs?.count ?? 0),
      message: { key: { remoteJid: jid, fromMe: false, id: n.attrs.id }, messageTimestamp: Number(n.attrs.t), message }
    }
  })
}
