import { createHash as waHash } from 'node:crypto'
import * as ownerFs from 'node:fs'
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
import { handleTv, isTvCmd } from './tv-cmd.mjs'
import { handleFilm, isFilmCmd } from './film-cmd.mjs'
import { handleLk21, isLk21Cmd } from './lk21-cmd.mjs'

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
      let bid = ''
      const mm = m?.message?.viewOnceMessage?.message ?? m?.message ?? {}
      const nf = mm.interactiveResponseMessage?.nativeFlowResponseMessage
      if (nf) { try { bid = JSON.parse(nf.paramsJson || '{}').id || '' } catch {} }
      bid = bid || mm.buttonsResponseMessage?.selectedButtonId || mm.templateButtonReplyMessage?.selectedId || mm.listResponseMessage?.singleSelectReply?.selectedRowId || ''
      if (!bid && mm.interactiveResponseMessage) {
        const t = String(mm.interactiveResponseMessage.body?.text ?? '')
        bid = /riwayat/i.test(t) ? '.history' : /laporkan/i.test(t) ? '.report 1' : /favorit/i.test(t) ? '.fav 1' : ''
        log('Balasan tombol tanpa id:', t)
      }
      if (typeof bid === 'string' && bid.startsWith('.')) { log('Tombol ditekan:', bid); m.message = { conversation: bid }; m.zfBtn = true }
      else if (mm.interactiveResponseMessage || mm.buttonsResponseMessage) log('Balasan tombol tak terbaca:', Object.keys(mm).join(','))
      if (m.zfBtn && /^\.(fav|favs|history|report)(\s|$)/.test(bid)) { runBtn(s, m, jid, bid).catch((e) => log('Tombol gagal:', e?.message ?? e)); continue }
      const ir = m?.message?.interactiveResponseMessage ?? m?.message?.viewOnceMessage?.message?.interactiveResponseMessage
      if (ir) {
        let rid = ''
        try { rid = JSON.parse(ir.nativeFlowResponseMessage?.paramsJson || '{}').id || '' } catch {}
        if (typeof rid === 'string' && rid.startsWith('.')) m.message = { conversation: rid }
      }
      if (/^\.link\s+https?:\/\//i.test(String(m?.message?.conversation ?? ''))) { s.sendMessage(jid, { text: m.message.conversation.slice(6).trim() }).catch(() => undefined); continue }
      if (botCmdText(m) === '.bot') { handleBotCommand(s, m, jid, jidToCode).catch((e) => log('.Bot gagal:', e?.message ?? e)); continue }
      if (/^\.(addowner|delowner)(\s|$)/.test(botCmdText(m))) { handleOwnerCmd(s, m, jid).catch((e) => log('.Owner gagal:', e?.message ?? e)); continue }
      if (botCmdText(m) === '.ulang') { handleUlang(s, m, jid).catch((e) => log('.Ulang gagal:', e?.message ?? e)); continue }
      if (botCmdText(m) === '.log') { handleLogCmd(s, m, jid).catch((e) => log('.Log gagal:', e?.message ?? e)); continue }
      if (/^\.(public|self)$/.test(botCmdText(m))) { handleModeCmd(s, m, jid, botCmdText(m) === '.public').catch((e) => log('.Mode gagal:', e?.message ?? e)); continue }
      if (/^\.(profile|stats)$/.test(botCmdText(m))) { handleInfoCmd(s, m, jid, botCmdText(m).slice(1)).catch((e) => log('.Info gagal:', e?.message ?? e)); continue }
      if (botCmdText(m) === '.owner') { handleOwnerCard(s, m, jid).catch((e) => log('.Owner gagal:', e?.message ?? e)); continue }
      if (exGate(s, (m.message?.conversation || m.message?.extendedTextMessage ? m : { ...m, message: { conversation: botCmdText(m) } }), jid)) continue
      if (isTvCmd(botCmdText(m))) { handleTv(s, m, jid, botCmdText(m), log).catch((e) => log('.Tv gagal:', e?.message ?? e)); continue }
      if (isFilmCmd(botCmdText(m))) { handleFilm(s, m, jid, botCmdText(m), log).catch((e) => log('.Film gagal:', e?.message ?? e)); continue }
      if (isLk21Cmd(botCmdText(m))) { handleLk21(s, m, jid, botCmdText(m), log, { isOk, canUse, isOwner: (sender) => allowedIds().includes(sender), sendDenied }).catch((e) => log('.Lk21 gagal:', e?.message ?? e)); continue }
      if (EX_CMDS.test(botCmdText(m))) { handleExtra(s, (m.message?.conversation || m.message?.extendedTextMessage ? m : { ...m, message: { conversation: botCmdText(m) } }), jid).catch((e) => log('.Extra gagal:', e?.message ?? e)); continue }
      if (autoFind(s, m, jid)) continue
      if (/^\.(find|cari)(\s|$)/.test(botCmdText(m))) { handleFindCmd(s, m, jid).catch((e) => log('.Find gagal:', e?.message ?? e)); continue }
      if (/^\.(history|fav|favs|delfav|report)(\s|$)/.test(botCmdText(m))) { handleListCmd(s, m, jid).catch((e) => log('.List gagal:', e?.message ?? e)); continue }
      if (/^\.pilih(\s|$)/.test(botCmdText(m))) { handlePilih(s, m, jid).catch((e) => log('.Pilih gagal:', e?.message ?? e)); continue }
      if (/^\.(menu|help)$/.test(botCmdText(m))) { handleMenuCmd(s, m, jid).catch((e) => log('.Menu gagal:', e?.message ?? e)); continue }
      if (botCmdText(m) === '.ping') { handlePing(s, m, jid).catch((e) => log('.Ping gagal:', e?.message ?? e)); continue }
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

// ---- Perintah .Bot (hanya pemilik nomor): ringkasan data bot ----
function botCmdText(m) {
  const t = m?.message?.conversation ?? m?.message?.extendedTextMessage?.text ?? ''
  return String(t).trim().toLowerCase()
}

async function handleBotCommand(sock, m, jid, channelMap) {
  const mg = m.message?.conversation || m.message?.extendedTextMessage ? m : { ...m, message: { conversation: botCmdText(m) } }
  if (exGate(sock, mg, jid)) return
  if (!allowedIds().includes(exSender(m, jid))) {
    const up = Math.floor(process.uptime())
    const teks = ['*\u{1F916} ZFINDER BOT AKTIF*', '', '\u{1F7E2} Status: Online', '\u23F1\uFE0F Uptime: ' + Math.floor(up / 3600) + 'j ' + Math.floor((up % 3600) / 60) + 'm', '', 'Bot berjalan normal.'].join('\n')
    await sock.sendMessage(jid, { text: teks }).catch(() => undefined)
    return
  }
  const own = String(WA_PHONE ?? '').replace(/\D/g, '')
  const numOf = (x) => String(x ?? '').split('@')[0].split(':')[0]
  const ALLOWED = allowedIds()
  const sender = m?.key?.fromMe ? own : numOf(m?.key?.participantAlt || m?.key?.remoteJidAlt || m?.key?.participant || jid)
  const isOwner = ALLOWED.includes(sender)
  if (!isOwner) {
    log('.Bot diabaikan, pengirim bukan pemilik:', jid)
    await sendDenied(sock, jid)
    return
  }
  try {
    await sock.sendMessage(jid, { react: { text: '🕑', key: m.key } }).catch(() => undefined)
    const H = 3600000
    const iso = (ms) => new Date(ms).toISOString()
    const wib = (back) => new Date(Date.now() + 7 * H - back * 24 * H).toISOString().slice(0, 10)
    const days = Array.from({ length: 7 }, (_, i) => wib(6 - i))
    const today = days[6]
    const cnt = async (table, where) => {
      let q = sb.from(table).select('*', { count: 'exact', head: true })
      if (where) q = where(q)
      const { count, error } = await q
      if (error) throw new Error(table + ': ' + error.message)
      return count ?? 0
    }
    const [users, act24, act7, blocked, ctr] = await Promise.all([
      cnt('bot_users'),
      cnt('bot_users', (q) => q.gte('last_seen', iso(Date.now() - 24 * H))),
      cnt('bot_users', (q) => q.gte('last_seen', iso(Date.now() - 7 * 24 * H))),
      cnt('bot_blocked'),
      sb.from('bot_counters').select('day,name,value').in('day', ['total', ...days]),
    ])
    if (ctr.error) throw new Error('bot_counters: ' + ctr.error.message)
    const g = (d, n) => Number((ctr.data ?? []).find((r) => r.day === d && r.name === n)?.value ?? 0)
    const f = (n) => Number(n).toLocaleString('id-ID')

    let dbTxt = 'n/a'
    try {
      const res = await fetch(`${SUPABASE_URL}/rest/v1/`, {
        headers: { apikey: SUPABASE_SERVICE_ROLE_KEY, Authorization: `Bearer ${SUPABASE_SERVICE_ROLE_KEY}` },
      })
      const spec = await res.json()
      const names = Object.keys(spec?.definitions ?? {})
      const counts = await Promise.all(names.map((t) => cnt(t).catch(() => 0)))
      dbTxt = `${f(names.length)} Tables · ${f(counts.reduce((a, b) => a + b, 0))} Rows`
    } catch (e) {
      dbTxt = 'gagal dibaca: ' + (e?.message ?? e)
    }

    const up = Math.floor(process.uptime())
    const upTxt = Math.floor(up / 3600) + 'j ' + Math.floor((up % 3600) / 60) + 'm'
    const ch = channelMap && typeof channelMap.size === 'number' ? channelMap.size : '-'

    const lines = [
      '*🤖 ZFINDER STATS*',
      '━━━━━━━━━━━━━━━━',
      '',
      '*👥 USERS*',
      `Total ${f(users)} · Active ${f(act24)} · Blocked ${f(blocked)}`,
      '',
      '*🔎 SEARCH*',
      `Today ${f(g(today, 'find'))} · Found ${f(g(today, 'find_ok'))} · Empty ${f(g(today, 'find_empty'))}`,
      `Total ${f(g('total', 'find'))} · Found ${f(g('total', 'find_ok'))} · Empty ${f(g('total', 'find_empty'))}`,
      `Reports ${f(g('total', 'report'))} · Errors ${f(g('total', 'error'))} · Favorites ${f(g('total', 'fav_add'))}`,
      '',
      '*📊 7-DAY ACTIVITY*',
      ...days.map((d) => `${d.slice(5)} · ${f(g(d, 'find'))}`),
      '',
      '*🗄 DATABASE*',
      dbTxt,
      '',
      '*⚙️ WORKER*',
      `Uptime ${upTxt}`,
      `Channels ${ch} · RAM ${Math.round(process.memoryUsage().rss / 1048576)} MB`,
      '',
      '━━━━━━━━━━━━━━━━',
      'ZFinder System Overview',
    ]
    await sock.sendMessage(jid, { text: lines.join('\n') })
    await sock.sendMessage(jid, { react: { text: '✅', key: m.key } }).catch(() => undefined)
  } catch (e) {
    await sock.sendMessage(jid, { text: '⚠️ .Bot gagal: ' + (e?.message ?? e) }).catch(() => undefined)
    await sock.sendMessage(jid, { react: { text: '❌', key: m.key } }).catch(() => undefined)
  }
}

// ---- Perintah .ping (hanya nomor yang diizinkan): cek bot masih hidup ----
async function handlePing(sock, m, jid) {
  const mg = m.message?.conversation || m.message?.extendedTextMessage ? m : { ...m, message: { conversation: botCmdText(m) } }
  if (exGate(sock, mg, jid)) return
  const own = String(WA_PHONE ?? '').replace(/\D/g, '')
  const numOf = (x) => String(x ?? '').split('@')[0].split(':')[0]
  const ALLOWED = allowedIds()
  const sender = m?.key?.fromMe ? own : numOf(m?.key?.participantAlt || m?.key?.remoteJidAlt || m?.key?.participant || jid)
  try {
    const t0 = Date.now()
    await sock.sendMessage(jid, { react: { text: '🕑', key: m.key } })
    const ms = Date.now() - t0
    const up = Math.floor(process.uptime())
    const upTxt = Math.floor(up / 3600) + 'j ' + Math.floor((up % 3600) / 60) + 'm'
    const lines = [
      '*🏓 ZFINDER · BOT PING*',
      '',
      '━━━━━━━━━━━━━━━━',
      '',
      '🟢 Status: Online',
      `⚡ Response: ${ms} ms`,
      `⏱️ Uptime: ${upTxt}`,
      '📡 Server: Active',
      '',
      'Bot masih berjalan normal.',
      '',
      '━━━━━━━━━━━━━━━━',
      'ZFinder Monitoring System',
    ]
    await sock.sendMessage(jid, { text: lines.join('\n') })
    await sock.sendMessage(jid, { react: { text: '✅', key: m.key } }).catch(() => undefined)
  } catch (e) {
    await sock.sendMessage(jid, { react: { text: '❌', key: m.key } }).catch(() => undefined)
  }
}

// ---- Penolakan akses: pesan untuk pengirim yang bukan admin ----
const deniedAt = new Map()
async function sendDenied(sock, jid) {
  const now = Date.now()
  if (now - (deniedAt.get(jid) ?? 0) < 30000) return
  deniedAt.set(jid, now)
  const lines = [
    '🚫 ADMIN ACCESS DENIED',
    '━━━━━━━━━━━━━━━━━━',
    '',
    '⚠️ AKSES DITOLAK!',
    '',
    'Maaf, akun kamu tidak memiliki izin untuk mengakses fitur administrator ZFinder.',
    '',
    '🔐 ACCESS INFORMATION',
    '👑 Admin khusus: *Zyxell*',
    '🛡️ Hak akses: Tidak tersedia',
    '❌ Status: "UNAUTHORIZED"',
    '',
    '📌 Fitur ini hanya dapat digunakan oleh administrator resmi.',
    '',
    '━━━━━━━━━━━━━━━━━━',
    '> 🔒 ZFinder Security System',
  ]
  await sock.sendMessage(jid, { text: lines.join('\n') }).catch(() => undefined)
}

// ---- Manajemen owner: .addowner / .delowner (disimpan di wa-worker/owners.json) ----
const OWNER_FILE = new URL('./owners.json', import.meta.url)
const OWNER_BASE = ['6285142014466', '6285694048084', '58012156850386', '159232406065179']
function loadOwners() {
  try {
    const j = JSON.parse(ownerFs.readFileSync(OWNER_FILE, 'utf8'))
    return Array.isArray(j) ? j : []
  } catch {
    return []
  }
}
function saveOwners(list) {
  ownerFs.writeFileSync(OWNER_FILE, JSON.stringify(list, null, 2))
}
function allowedIds() {
  const ids = [...OWNER_BASE]
  for (const o of loadOwners()) {
    ids.push(o.number)
    for (const l of o.lids ?? []) ids.push(l)
  }
  return ids
}
function ownerBox(title, intro, name, number, status, role, outro) {
  return [
    title,
    '',
    intro,
    '',
    '┌─ OWNER INFORMATION',
    '│',
    `├ Nama : ${name}`,
    `├ Nomor : ${number}`,
    `├ Status : ${status}`,
    `└ Role : ${role}`,
    '',
    outro,
  ].join('\n')
}

async function handleOwnerCmd(sock, m, jid) {
  const own = String(WA_PHONE ?? '').replace(/\D/g, '')
  const numOf = (x) => String(x ?? '').split('@')[0].split(':')[0]
  const sender = m?.key?.fromMe ? own : numOf(m?.key?.participantAlt || m?.key?.remoteJidAlt || m?.key?.participant || jid)
  if (!OWNER_BASE.includes(sender)) {
    log('.Owner diabaikan, pengirim bukan owner utama:', jid)
    await sendDenied(sock, jid)
    return
  }
  const react = (t) => sock.sendMessage(jid, { react: { text: t, key: m.key } }).catch(() => undefined)
  const say = (t) => sock.sendMessage(jid, { text: t })
  const fail = async (reason) => {
    const t = [
      '⚠️ OWNER MANAGEMENT — FAILED',
      '',
      'Permintaan tidak dapat diproses.',
      '',
      `Alasan: ${reason}`,
      '',
      'Silakan periksa kembali nomor pengguna atau status Owner sebelum mencoba kembali.',
    ]
    await say(t.join('\n'))
    await react('❌')
  }
  try {
    await react('🕑')
    const raw = String(m?.message?.conversation ?? m?.message?.extendedTextMessage?.text ?? '').trim()
    const parts = raw.split(/\s+/)
    const add = parts[0].toLowerCase() === '.addowner'
    const cmdName = add ? '.addowner' : '.delowner'
    let num = String(parts[1] ?? '').replace(/\D/g, '')
    if (num.startsWith('0')) num = '62' + num.slice(1)
    else if (num.startsWith('8')) num = '62' + num
    if (!/^\d{8,15}$/.test(num)) {
      const t = [
        '⚠️ OWNER MANAGEMENT — INVALID FORMAT',
        '',
        '✦ Permintaan gagal diproses!',
        '',
        'Format perintah yang digunakan tidak sesuai dengan ketentuan sistem.',
        '',
        '┌─ PANDUAN PENGGUNAAN',
        '│',
        `├ Command : "${cmdName}"`,
        `├ Format : "${cmdName} <nomor>"`,
        `├ Contoh : "${cmdName} 6281234567890"`,
        '└ Status : ❌ Invalid Format',
        '',
        '💡 PETUNJUK',
        'Pastikan nomor menggunakan kode negara (62), tanpa tanda "+", spasi, atau karakter tambahan.',
        '',
        '⟳ Silakan periksa kembali format perintah dan coba ulangi permintaan Anda.',
      ]
      await say(t.join('\n'))
      await react('❌')
      return
    }
    const list = loadOwners()
    const idx = list.findIndex((o) => o.number === num)
    if (add) {
      if (OWNER_BASE.includes(num) || idx >= 0) return await fail('Nomor tersebut sudah terdaftar sebagai Owner.')
      let lid = null
      try {
        const res = await sock.onWhatsApp(num)
        if (Array.isArray(res) && res[0] && res[0].exists === false) return await fail('Nomor tidak terdaftar di WhatsApp.')
        lid = res?.[0]?.lid ?? null
      } catch {}
      if (!lid) {
        try { lid = await sock?.signalRepository?.lidMapping?.getLIDForPN?.(num + '@s.whatsapp.net') } catch {}
      }
      const name = parts.slice(2).join(' ').slice(0, 40) || '-'
      list.push({ number: num, name, lids: lid ? [numOf(lid)] : [] })
      saveOwners(list)
      await sock.sendMessage(jid, { text: ['✦ ADD OWNER — SUCCESS', '', 'Berhasil menambahkan pengguna sebagai Owner.', '', '┌─ OWNER INFORMATION', '│', `├ Nama : @${num}`, `├ Nomor : ${num}`, '├ Status : Active', '└ Role : Owner', '', 'Akses Owner kini telah diberikan kepada pengguna tersebut.'].join('\n'), mentions: [num + '@s.whatsapp.net'] })
    } else {
      if (OWNER_BASE.includes(num)) return await fail('Owner utama tidak dapat dihapus.')
      if (idx < 0) return await fail('Nomor tersebut bukan Owner.')
      const gone = list.splice(idx, 1)[0]
      saveOwners(list)
      await sock.sendMessage(jid, { text: ['✦ DELETE OWNER — SUCCESS', 'Berhasil menghapus akses Owner dari pengguna.', '┌─ OWNER INFORMATION', '│', `├ Nama : @${num}`, `├ Nomor : ${num}`, '├ Status : Removed', '└ Role : User', 'Hak akses Owner pengguna tersebut telah dicabut.'].join('\n'), mentions: [num + '@s.whatsapp.net'] })
    }
    await react('✅')
  } catch (e) {
    await fail('Terjadi kesalahan: ' + (e?.message ?? e)).catch(() => undefined)
  }
}

// ---- Perintah .find / .cari (khusus owner): memakai API website + cache bersama ----
const WEB_BASE = (process.env.WEB_BASE || 'https://zfinder.my.id').replace(/\/$/, '')
const WA_REPORT_HIDE = 5
const WA_MAX_PRESETS = 6
const waSha = (s) => waHash('sha1').update(s).digest('hex')
const waDay = () => new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 10)
const waNorm = (u) => {
  try {
    const x = new URL(u.trim())
    return `${x.hostname.toLowerCase()}${x.pathname.replace(/\/+$/, '')}`
  } catch {
    return u.trim().toLowerCase()
  }
}
const waFindKey = (u) => 'find:' + waSha(waNorm(u)).slice(0, 20)
const waQueryKey = (q) => 'q:' + waSha(q.trim().toLowerCase()).slice(0, 20)
const waIncr = (name) => sb.rpc('bot_incr', { p_day: waDay(), p_name: name }).then(() => undefined, () => undefined)
async function waKvGet(key) {
  const { data, error } = await sb.from('bot_kv').select('value').eq('key', key).gt('expires_at', new Date().toISOString()).maybeSingle()
  if (error) throw new Error(error.message)
  return data ? data.value : null
}
async function waKvSet(key, value, sec) {
  const { error } = await sb.from('bot_kv').upsert({ key, value, expires_at: new Date(Date.now() + sec * 1000).toISOString() }, { onConflict: 'key' })
  if (error) throw new Error(error.message)
}
const WA_TRACE_NOTE = {
  'profile-unreadable': 'Profil kreator tidak bisa dibaca',
  'bio-no-link': 'Bio kreator tidak memiliki tautan',
  'bio-link-unreachable': 'Tautan bio kreator tidak bisa dibuka',
  'channel-not-found': 'Saluran kreator tidak ditemukan',
  'group-unreadable': 'Hanya grup WhatsApp yang ditemukan, isinya tidak bisa dibaca',
  'posts-inaccessible': 'Saluran ditemukan, tapi postingannya belum bisa diakses',
  'no-match': 'Tidak ada postingan yang cocok dengan video ini',
  'match-no-preset': 'Video cocok, tapi postingannya tidak memuat link preset',
  'preset-unreachable': 'Link preset ditemukan tapi tidak bisa dibuka',
}

async function waTrace(url, author) {
  const q = new URLSearchParams({ url, author: String(author ?? '').replace(/^@/, '') })
  if (process.env.WA_TRACE_KEY) q.set('key', process.env.WA_TRACE_KEY)
  const res = await fetch(`${WEB_BASE}/api/trace?${q}`, { cache: 'no-store', signal: AbortSignal.timeout(58000) })
  const json = await res.json().catch(() => null)
  if (!res.ok || !json?.ok) throw new Error(json?.error || `Penelusuran gagal (${res.status})`)
  return json
}

async function waCallApi(path, params) {
  const res = await fetch(`${WEB_BASE}${path}?${new URLSearchParams(params)}`, { cache: 'no-store', signal: AbortSignal.timeout(45000) })
  const json = await res.json().catch(() => null)
  if (!res.ok || !json?.ok) throw new Error(json?.error || `Permintaan ${path} gagal (${res.status})`)
  return json
}
async function waRetry(fn) {
  try {
    return await fn()
  } catch (e) {
    const msg = e instanceof Error ? e.message : ''
    if (!/timeout|timed out|fetch failed|network|econn|etimedout|abort|\b5\d\d\b|\b429\b/i.test(msg)) throw e
    await new Promise((r) => setTimeout(r, 400))
    return fn()
  }
}
const waHttp = (v) => (typeof v === 'string' && /^https?:\/\//i.test(v) ? v : undefined)
const waName = (raw, fb) => {
  if (!raw) return fb
  if (typeof raw === 'string') return raw
  return String(raw.unique_id || raw.uniqueId || raw.nickname || fb)
}
const waSource = (p) => {
  const raw = String(p?.source ?? p?.from ?? p?.origin ?? '').toLowerCase()
  if (/comment|komentar/.test(raw)) return 'Dari komentar'
  if (/owner|author|caption|desc|pemilik/.test(raw)) return 'Dari pemilik video'
  return undefined
}
async function waFindPresets(videoUrl) {
  const json = await waCallApi('/api/find', { url: videoUrl })
  const dw = json.data || {}
  const vd = json.video || dw.video || {}
  const author = waName(json.author || vd.author || dw.author, 'Unknown')
  const s = vd.stats || vd.statistics || json.stats || dw.stats || {}
  const music = vd.music || json.music || dw.music || {}
  const src = Array.isArray(json.presets) ? json.presets : Array.isArray(dw.presets) ? dw.presets : []
  const presets = src
    .map((p) => ({ url: String(p?.url || ''), size: p?.size ? String(p.size) : undefined, author: waName(p?.author, author), source: waSource(p) }))
    .filter((p) => /^https?:\/\//i.test(p.url))
  return {
    video: {
      author,
      views: s.play_count ?? s.views ?? vd.play_count,
      likes: s.digg_count ?? s.likes ?? vd.digg_count,
      comments: s.comment_count ?? s.comments ?? vd.comment_count,
      musicTitle: typeof music.title === 'string' ? music.title : undefined,
      playUrl: waHttp(vd.hdplay) ?? waHttp(vd.play) ?? waHttp(dw.rawVideoUrl),
      cover: waHttp(vd.cover) ?? waHttp(dw.cover),
    },
    presets,
  }
}

const WA_ALIGHT = /(^|\.)alightcreative\.com$|(^|\.)alightmotion\.com$|(^|\.)alight\.link$/i
async function waProbe(url) {
  try {
    if (!WA_ALIGHT.test(new URL(url).hostname)) return 'unknown'
    const res = await fetch(url, {
      method: 'GET',
      redirect: 'follow',
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; ZFinderBot/1.0)', Accept: 'text/html' },
      signal: AbortSignal.timeout(2500),
    })
    res.body?.cancel().catch(() => undefined)
    if (res.status === 404 || res.status === 410) return 'dead'
    return res.ok ? 'alive' : 'unknown'
  } catch {
    return 'unknown'
  }
}
async function waFilterAlive(items) {
  const cands = items.slice(0, 12)
  const keys = cands.map((c) => 'alive:' + waSha(c.url).slice(0, 20))
  const known = {}
  try {
    const { data } = await sb.from('bot_kv').select('key,value').in('key', keys).gt('expires_at', new Date().toISOString())
    const byKey = new Map((data ?? []).map((r) => [r.key, r.value === true]))
    cands.forEach((c, i) => {
      if (byKey.has(keys[i])) known[c.url] = byKey.get(keys[i])
    })
  } catch {}
  const unknown = cands.filter((c) => !(c.url in known))
  const probed = await Promise.all(unknown.map(async (c) => ({ c, st: await waProbe(c.url) })))
  for (const { c, st } of probed) {
    if (st === 'unknown') continue
    const ok = st === 'alive'
    known[c.url] = ok
    waKvSet('alive:' + waSha(c.url).slice(0, 20), ok, ok ? 6 * 3600 : 24 * 3600).catch(() => undefined)
  }
  const dead = cands.filter((c) => known[c.url] === false)
  return { alive: items.filter((i) => !dead.includes(i)), dead }
}
async function waReportCounts(urls) {
  const out = {}
  if (urls.length === 0) return out
  const ids = [...new Set(urls.map((u) => waSha(u).slice(0, 10)))]
  const { data, error } = await sb.from('bot_reports').select('id,report_count').in('id', ids)
  if (error) throw new Error(error.message)
  const byId = new Map((data ?? []).map((r) => [String(r.id), Number(r.report_count)]))
  for (const u of urls) out[u] = byId.get(waSha(u).slice(0, 10)) ?? 0
  return out
}

const waFmt = (n) => (n === undefined || n === null || n === '' || Number.isNaN(Number(n)) || Number(n) === 0 ? '-' : Number(n).toLocaleString('id-ID'))
async function sendFindCard(sock, jid, bodyText, openUrl) {
  try {
    if (typeof lib.generateWAMessageFromContent !== 'function') throw new Error('generateWAMessageFromContent tidak tersedia')
    const row = (title, description) => ({ title, description, id: title.split(' ')[0] })
    const sections = [
      { title: 'Hasil ini', rows: [row('.fav <nomor>', 'Simpan preset ke favorit'), row('.report <nomor>', 'Laporkan preset mati')] },
      { title: 'Cari lagi', rows: [row('.find <link>', 'Cari preset dari link video'), row('.cari <kata kunci>', 'Cari lewat kata kunci'), row('.pilih <nomor>', 'Pilih hasil pencarian')] },
      { title: 'Koleksi', rows: [row('.history', 'Riwayat pencarian terakhir'), row('.favs', 'Lihat daftar favorit')] },
    ]
    const btn = (n, o) => ({ name: n, buttonParamsJson: JSON.stringify(o) })
    const buttons = [btn('single_select', { title: '📋 Fitur Terkait', sections })]
    if (openUrl) buttons.push(btn('cta_url', { display_text: '🔗 Buka Preset', url: openUrl, merchant_url: openUrl }))
    const I = lib.proto.Message.InteractiveMessage
    const content = {
      viewOnceMessage: {
        message: {
          messageContextInfo: { deviceListMetadata: {}, deviceListMetadataVersion: 2 },
          interactiveMessage: I.create({
            header: I.Header.create({ title: '✦ ZFinder ✦  |  Prefix: .', hasMediaAttachment: false }),
            body: I.Body.create({ text: bodyText }),
            footer: I.Footer.create({ text: 'ZFinder · Preset Finder' }),
            nativeFlowMessage: I.NativeFlowMessage.create({ buttons, messageParamsJson: '' }),
          }),
        },
      },
    }
    const msg = lib.generateWAMessageFromContent(jid, content, { userJid: sock.user?.id })
    await sock.relayMessage(jid, msg.message, {
      messageId: msg.key.id,
      additionalNodes: [{ tag: 'biz', attrs: {}, content: [{ tag: 'interactive', attrs: { type: 'native_flow', v: '1' }, content: [{ tag: 'native_flow', attrs: { v: '9', name: 'mixed' } }] }] }],
    })
    return true
  } catch (e) {
    log('.Find tombol gagal:', e?.message ?? e)
    return false
  }
}

function detectPlatform(arg) {
  try {
    const h = new URL(arg).hostname.toLowerCase()
    if (h.includes('tiktok')) return 'TikTok'
    if (h.includes('instagram')) return 'Instagram'
    if (h.includes('youtube') || h === 'youtu.be') return 'YouTube'
    if (h.includes('facebook') || h === 'fb.watch') return 'Facebook'
    return h.replace(/^www\./, '')
  } catch {}
  return 'Video'
}

function buildNotFoundCaption(video, arg, hadAll, note) {
  const author = String(video?.author ?? '').replace(/^@/, '') || '-'
  return [
    '╭━━━〔 🔎 ZFINDER SEARCH RESULT 〕━━━╮',
    '',
    '〔 🎬 VIDEO INFORMATION 〕',
    '👤 Creator : @' + author,
    '📱 Platform : ' + detectPlatform(arg),
    '🔎 Source : Video Description',
    '',
    '━━━━━━━━━━━━━━━━━━━━',
    '',
    '〔 ⚙️ SEARCH ANALYSIS 〕',
    '🔍 Search Status : Completed',
    '🧩 Match Result : Not Matched',
    '🔗 Preset Detection : Failed',
    '',
    '━━━━━━━━━━━━━━━━━━━━',
    '',
    '〔 🎞️ ALIGHT MOTION PRESET 〕',
    '⚠️ Status : Preset Not Found',
    '📦 Format : Alight Motion',
    note ? '💡 Note : ' + note : hadAll ? '💡 Note : Semua preset dilaporkan mati atau tidak aktif' : '💡 Note : Video ini tidak memiliki preset yang terdeteksi',
    '',
    '╰━━━━━━━━━━━━━━━━━━━━╯',
  ].join('\n')
}

function buildFindCaption(video, arg, shown) {
  const author = String(video?.author ?? '').replace(/^@/, '') || '-'
  let platform = 'Video'
  try {
    const h = new URL(arg).hostname.toLowerCase()
    if (h.includes('tiktok')) platform = 'TikTok'
    else if (h.includes('instagram')) platform = 'Instagram'
    else if (h.includes('youtube') || h === 'youtu.be') platform = 'YouTube'
    else if (h.includes('facebook') || h === 'fb.watch') platform = 'Facebook'
    else platform = h.replace(/^www\./, '')
  } catch {}
  const build = (linkLines) => [
    '╭━━━〔 🔎 ZFINDER SEARCH RESULT 〕━━━╮',
    '',
    '〔 🎬 VIDEO INFORMATION 〕',
    '👤 Creator : @' + author,
    '📱 Platform : ' + platform,
    '🔎 Source : ' + (shown[0]?.srcLabel || 'Video Description'),
    '',
    '━━━━━━━━━━━━━━━━━━━━',
    '',
    '〔 ⚙️ SEARCH ANALYSIS 〕',
    '🔍 Search Status : Completed',
    '🧩 Match Result : Matched',
    '🔗 Preset Detection : Successful',
    '',
    '━━━━━━━━━━━━━━━━━━━━',
    '',
    '〔 🎞️ ALIGHT MOTION PRESET 〕',
    '✅ Status : Preset Found',
    '📦 Format : Alight Motion',
    '🔗 Preset Link :',
    ...linkLines,
    '',
    '╰━━━━━━━━━━━━━━━━━━━━╯',
  ].join('\n')
  const links = shown.map((p, i) => (shown.length === 1 ? '➤ ' : '➤ ' + (i + 1) + '. ') + p.url)
  const hint = []
  const full = build([...links, ...hint])
  if (full.length <= 1000) return { text: full, extra: '' }
  return { text: build(['(daftar link ada di pesan berikutnya)']), extra: [...links, ...hint].join('\n') }
}

async function runBtn(sock, m, jid, cmd) {
  const numOf = (x) => String(x ?? '').split('@')[0].split(':')[0]
  const own = String(WA_PHONE ?? '').replace(/\D/g, '')
  const sender = m?.key?.fromMe ? own : numOf(m?.key?.participantAlt || m?.key?.remoteJidAlt || m?.key?.participant || jid)
  if (!allowedIds().includes(sender)) return
  const kind = cmd.startsWith('.fav ') ? 'fav' : cmd === '.favs' ? 'favs' : cmd === '.history' ? 'history' : 'report'
  const card = (title, lines) => [
    '\u256D\u2500\u300C ' + title + ' \u300D',
    '\u2502',
    ...lines.map((l) => (l === '' ? '\u2502' : '\u2502 ' + l)),
    '\u2502',
    '\u2570\u2500 ZFINDER \u2014 PRESET FINDER',
  ].join('\n')
  let failed = false
  const out = []
  const proxy = new Proxy(sock, { get(t, k) {
    if (k === 'sendMessage') return (j, c, o) => {
      if (c?.react) { if (c.react.text === '\u274C') failed = true; return Promise.resolve() }
      if (typeof c?.text === 'string' && !c.mentions) { out.push(c.text); return Promise.resolve() }
      return t.sendMessage(j, c, o)
    }
    const v = t[k]
    return typeof v === 'function' ? v.bind(t) : v
  } })
  const react = (t) => sock.sendMessage(jid, { react: { text: t, key: m.key } }).catch(() => undefined)
  await react('\u{1F550}')
  try { await handleListCmd(proxy, m, jid) } catch (e) { failed = true; log('Tombol gagal:', e?.message ?? e) }
  await react(failed ? '\u274C' : '\u2705')
  const why = String(out[0] ?? '').split('\n')[0].replace(/^[^\p{L}\p{N}]+/u, '').slice(0, 40) || 'Preset sudah tersimpan'
  let text = ''
  if (kind === 'fav') {
    text = failed
      ? card('\u26A0\uFE0F FAVORIT \u2014 GAGAL', ['Preset tidak dapat ditambahkan', 'ke daftar favorit.', '', '\u{1F50E} Alasan : ' + why, '\u{1F4E6} Status : Failed', '', 'Periksa kembali daftar favorit', 'sebelum mencoba lagi.'])
      : card('\u2B50 FAVORIT \u2014 BERHASIL', ['Preset berhasil ditambahkan ke', 'daftar favorit kamu.', '', '\u{1F4E6} Status : Saved', '\u{1F517} Preset : Berhasil disimpan', '', 'Gunakan .favs untuk melihat', 'daftar preset favorit kamu.'])
  } else if (kind === 'history' || kind === 'favs') {
    text = failed
      ? card('\u26A0\uFE0F RIWAYAT \u2014 GAGAL', ['Riwayat pencarian tidak dapat', 'dimuat saat ini.', '', '\u{1F4CA} Status : Failed', '\u{1F50E} Data : Unavailable', '', 'Silakan coba kembali beberapa', 'saat lagi.'])
      : card('\u{1F558} RIWAYAT \u2014 BERHASIL', ['Riwayat pencarian berhasil', 'ditemukan dan ditampilkan.', '', '\u{1F4CA} Status : Loaded', '\u{1F50E} Data : Available', '', 'Berikut daftar pencarian', 'yang pernah kamu lakukan.'])
  } else {
    text = failed
      ? card('\u26A0\uFE0F LAPORAN \u2014 GAGAL', ['Laporan tidak dapat diproses', 'oleh sistem ZFinder.', '', '\u{1F4E1} Status : Failed', '\u{1F4CB} Report : Not Submitted', '', 'Kemungkinan link tidak valid', 'atau laporan sudah dikirim.', '', 'Silakan periksa kembali dan', 'coba beberapa saat lagi.'])
      : card('\u{1F6A8} LAPORAN \u2014 BERHASIL', ['Laporan berhasil dikirim', 'ke sistem ZFinder.', '', '\u{1F4E1} Status : Submitted', '\u{1F4CB} Report : Received', '\u{1F517} Link : Recorded', '', 'Terima kasih telah membantu', 'meningkatkan kualitas database', 'preset ZFinder.'])
  }
  await sock.sendMessage(jid, { text }).catch(() => undefined)
  if (!failed && (kind === 'history' || kind === 'favs')) for (const t of out) await sock.sendMessage(jid, { text: t }).catch(() => undefined)
}

const lastFind = new Map()
const deepSet = new Set()
const forceFresh = new Set()
async function handleUlang(sock, m, jid) {
  const numOf = (x) => String(x ?? '').split('@')[0].split(':')[0]
  const own = String(WA_PHONE ?? '').replace(/\D/g, '')
  const sender = m?.key?.fromMe ? own : numOf(m?.key?.participantAlt || m?.key?.remoteJidAlt || m?.key?.participant || jid)
  if (!isOk(sender)) return
  const url = lastFind.get(jid)
  if (!url) { await sock.sendMessage(jid, { text: '\u26A0\uFE0F Belum ada pencarian di chat ini. Tempel link video dulu.' }); return }
  forceFresh.add(url); deepSet.add(url)
  await sock.sendMessage(jid, { text: '\u{1F504} Mencari ulang dari awal (tanpa cache)...' }).catch(() => undefined)
  await handleFindCmd(sock, { ...m, message: { conversation: '.find ' + url } }, jid)
}

async function handleLogCmd(sock, m, jid) {
  const numOf = (x) => String(x ?? '').split('@')[0].split(':')[0]
  const own = String(WA_PHONE ?? '').replace(/\D/g, '')
  const sender = m?.key?.fromMe ? own : numOf(m?.key?.participantAlt || m?.key?.remoteJidAlt || m?.key?.participant || jid)
  if (!allowedIds().includes(sender)) { await sendDenied(sock, jid); return }
  const fsm = await import('node:fs')
  let raw = null
  for (const p of ['worker.log', 'wa-worker/worker.log']) { try { raw = fsm.readFileSync(p, 'utf8'); break } catch {} }
  if (raw === null) { await sock.sendMessage(jid, { text: '\u26A0\uFE0F File worker.log tidak ditemukan.' }); return }
  const ev = raw.split('\n').filter((l) => l.trim() && !/postingan dibaca|^nohup/.test(l)).slice(-10)
  const body = ev.length ? ev.map((l) => '\u2502 ' + l.slice(0, 80)) : ['\u2502 Belum ada kejadian.']
  const text = ['\u256D\u2500\u300C \u{1F4DD} LOG AKTIVITAS \u300D', '\u2502', ...body, '\u2502', '\u2502 Jam log memakai UTC (WIB \u2212 7)', '\u2570\u2500 ZFINDER \u2014 PRESET FINDER'].join('\n')
  await sock.sendMessage(jid, { text })
}

const zfFs = process.getBuiltinModule('node:fs')
const MODE_FILE = new URL('./mode.json', import.meta.url)
let waPublic = false
try { waPublic = JSON.parse(zfFs.readFileSync(MODE_FILE, 'utf8')).public === true } catch {}
const pubHits = new Map()
function isOk(sender) { return allowedIds().includes(sender) || waPublic }
function canUse(sender) {
  if (allowedIds().includes(sender)) return true
  if (!waPublic) return false
  const now = Date.now()
  const arr = (pubHits.get(sender) ?? []).filter((t) => now - t < 60000)
  if (arr.length >= 5) return false
  arr.push(now)
  pubHits.set(sender, arr)
  return true
}
async function handleModeCmd(sock, m, jid, on) {
  const numOf = (x) => String(x ?? '').split('@')[0].split(':')[0]
  const own = String(WA_PHONE ?? '').replace(/\D/g, '')
  const sender = m?.key?.fromMe ? own : numOf(m?.key?.participantAlt || m?.key?.remoteJidAlt || m?.key?.participant || jid)
  if (!allowedIds().includes(sender)) { await sendDenied(sock, jid); return }
  waPublic = on
  try { zfFs.writeFileSync(MODE_FILE, JSON.stringify({ public: on })) } catch (e) { log('Simpan mode gagal:', e?.message ?? e) }
  const lines = on
    ? ['Bot sekarang bisa dipakai semua orang.', '', '\u{1F513} Mode : Public', '\u{1F50D} Akses : Pencarian terbuka', '\u{1F512} Owner : Tetap terkunci', '', 'Batas non-owner: 5 pencarian/menit.', 'Gunakan .self untuk mengunci lagi.']
    : ['Bot sekarang hanya untuk owner.', '', '\u{1F512} Mode : Self', '\u{1F50D} Akses : Owner saja', '', 'Gunakan .public untuk membuka akses.']
  const text = ['\u256D\u2500\u300C ' + (on ? '\u{1F513} MODE PUBLIC' : '\u{1F512} MODE SELF') + ' \u300D', '\u2502', ...lines.map((l) => (l === '' ? '\u2502' : '\u2502 ' + l)), '\u2502', '\u2570\u2500 ZFINDER \u2014 PRESET FINDER'].join('\n')
  await sock.sendMessage(jid, { text })
}

async function handleInfoCmd(sock, m, jid, kind) {
  const numOf = (x) => String(x ?? '').split('@')[0].split(':')[0]
  const own = String(WA_PHONE ?? '').replace(/\D/g, '')
  const sender = m?.key?.fromMe ? own : numOf(m?.key?.participantAlt || m?.key?.remoteJidAlt || m?.key?.participant || jid)
  if (!isOk(sender)) { await sendDenied(sock, jid); return }
  const isOwn = allowedIds().includes(sender)
  const box = (t, a) => ['\u256D\u2500\u300C ' + t + ' \u300D', '\u2502', ...a.map((x) => '\u2502 ' + x), '\u2502', '\u2570\u2500 ZFINDER \u2014 PRESET FINDER'].join('\n')
  const up = Math.floor(process.uptime())
  const upTxt = Math.floor(up / 3600) + 'j ' + Math.floor((up % 3600) / 60) + 'm'
  let text
  if (kind === 'profile') {
    text = box('\u{1F464} PROFIL', ['\u{1F4DB} Nama : ' + String(m?.pushName || '-').slice(0, 30), '\u{1F4DE} Nomor : ' + (sender || '-'), '\u{1F396}\uFE0F Status : ' + (isOwn ? 'Owner' : 'User')])
  } else {
    let n = '-'
    if (isOwn) { try { const r = await sb.from('wa_history').select('*', { count: 'exact', head: true }).eq('owner', WA_OWNER); n = String(r.count ?? '-') } catch {} }
    text = box('\u{1F4CA} STATISTIK', ['\u{1F50E} Pencarian tersimpan : ' + n, '\u23F1\uFE0F Uptime bot : ' + upTxt, '\u{1F513} Mode : ' + (waPublic ? 'Public' : 'Self')])
  }
  await sock.sendMessage(jid, { text })
}

const OWNER_CHANNEL = process.env.WA_OWNER_CHANNEL || 'https://whatsapp.com/channel/0029VbCxvIN2Jl8BEre7xj2q'
const OWNER_SITE = process.env.WA_OWNER_SITE || 'https://zyxell.my.id'
async function handleOwnerCard(sock, m, jid) {
  const numOf = (x) => String(x ?? '').split('@')[0].split(':')[0]
  const own = String(WA_PHONE ?? '').replace(/\D/g, '')
  const sender = m?.key?.fromMe ? own : numOf(m?.key?.participantAlt || m?.key?.remoteJidAlt || m?.key?.participant || jid)
  if (!isOk(sender)) { await sendDenied(sock, jid); return }
  const rd = (n) => { try { return zfFs.readFileSync(new URL('./' + n, import.meta.url)) } catch { return null } }
  const banner = rd('owner-banner.jpg') || rd('banner.jpg')
  const avatar = rd('owner-profile.jpg')
  const caption = [
    'Contact owner di atas ya kak',
    'jika ingin bertanya tentang bot bisa langsung chat saja',
    '',
    'Channel:',
    OWNER_CHANNEL,
    '',
    'Website: ' + OWNER_SITE,
  ].join('\n')
  const contextInfo = avatar ? { externalAdReply: { title: 'zyxell', body: 'Owner: zyxell', thumbnail: avatar, mediaType: 1, sourceUrl: 'https://wa.me/' + own } } : undefined
  try {
    if (banner && typeof lib.prepareWAMessageMedia === 'function') {
      const media = await lib.prepareWAMessageMedia({ image: banner }, { upload: sock.waUploadToServer })
      const bt = (n, o) => ({ name: n, buttonParamsJson: JSON.stringify(o) })
      const url = (text, u) => bt('cta_url', { display_text: text, url: u, merchant_url: u })
      const buttons = [url('\u{1F464} Chat Owner', 'https://wa.me/6285142014466'), url('\u{1F4E2} Channel', OWNER_CHANNEL), url('\u{1F310} Website', OWNER_SITE)]
      const I = lib.proto.Message.InteractiveMessage
      const body = ['\u{1F464} *zyxell*', 'Owner: zyxell', 'Ini Ownernya', '', 'Contact owner di bawah ya kak', 'jika ingin bertanya tentang bot bisa langsung chat saja'].join('\n')
      const content = { viewOnceMessage: { message: { messageContextInfo: { deviceListMetadata: {}, deviceListMetadataVersion: 2 }, interactiveMessage: I.create({
        header: I.Header.create({ title: '', hasMediaAttachment: true, ...media }),
        body: I.Body.create({ text: body }),
        footer: I.Footer.create({ text: 'ZFinder \u00B7 Preset Finder' }),
        nativeFlowMessage: I.NativeFlowMessage.create({ buttons, messageParamsJson: '' }),
      }) } } }
      const msg = lib.generateWAMessageFromContent(jid, content, { userJid: sock.user?.id })
      await sock.relayMessage(jid, msg.message, { messageId: msg.key.id, additionalNodes: [{ tag: 'biz', attrs: {}, content: [{ tag: 'interactive', attrs: { type: 'native_flow', v: '1' }, content: [{ tag: 'native_flow', attrs: { v: '9', name: 'mixed' } }] }] }] })
      return
    }
  } catch (e) { log('Kartu owner gagal:', e?.message ?? e) }
  let nl = null
  try { const md = await sock.newsletterMetadata('invite', OWNER_CHANNEL.split('/').pop()); nl = md?.id } catch (e) { log('Data channel gagal:', e?.message ?? e) }
  const ci = nl ? { isForwarded: true, forwardingScore: 1, forwardedNewsletterMessageInfo: { newsletterJid: nl, newsletterName: 'zyxell', serverMessageId: -1 } } : undefined
  try { await sock.sendMessage(jid, banner ? { image: banner, caption, contextInfo: ci } : { text: caption, contextInfo: ci }) } catch (e) {
    log('Kirim banner gagal:', e?.message ?? e)
    await sock.sendMessage(jid, banner ? { image: banner, caption } : { text: caption })
  }
  const vcard = ['BEGIN:VCARD', 'VERSION:3.0', 'FN:zyxell', 'ORG:zyxell;', 'TEL;type=CELL;type=VOICE;waid=' + own + ':+' + own, 'X-WA-BIZ-NAME:zyxell', 'X-WA-BIZ-DESCRIPTION:Developer: zyxell', 'END:VCARD'].join('\n')
  await sock.sendMessage(jid, { contacts: { displayName: 'zyxell', contacts: [{ vcard }] } })
}

const EX_FILE = new URL('./extra.json', import.meta.url)
let exSt = { maint: false, blocked: [] }
try { exSt = { ...exSt, ...JSON.parse(zfFs.readFileSync(EX_FILE, 'utf8')) } } catch {}
const exSave = () => { try { zfFs.writeFileSync(EX_FILE, JSON.stringify(exSt)) } catch (e) { log('Simpan extra gagal:', e?.message ?? e) } }
const exCard = (title, lines) => ['\u256D\u2500\u300C ' + title + ' \u300D', '\u2502', ...lines.map((l) => (l === '' ? '\u2502' : '\u2502 ' + l)), '\u2502', '\u2570\u2500 ZFINDER \u2014 PRESET FINDER'].join('\n')
const exSender = (m, jid) => {
  const numOf = (x) => String(x ?? '').split('@')[0].split(':')[0]
  const own = String(WA_PHONE ?? '').replace(/\D/g, '')
  return m?.key?.fromMe ? own : numOf(m?.key?.participantAlt || m?.key?.remoteJidAlt || m?.key?.participant || jid)
}
const maintSeen = new Map()
function exGate(sock, m, jid) {
  const t = String(m?.message?.conversation ?? m?.message?.extendedTextMessage?.text ?? '').trim()
  if (!t.startsWith('.') && !/tiktok\.com/i.test(t)) return false
  const s = exSender(m, jid)
  if (allowedIds().includes(s)) return false
  if (exSt.blocked.includes(s)) return true
  if (exSt.maint) {
    const now = Date.now()
    if (now - (maintSeen.get(jid) ?? 0) > 60000) {
      maintSeen.set(jid, now)
      sock.sendMessage(jid, { text: exCard('\u{1F6E0}\uFE0F MAINTENANCE', ['Bot sedang dalam perbaikan.', 'Silakan coba lagi nanti.']) }).catch(() => undefined)
    }
    return true
  }
  return false
}
const EX_CMDS = /^\.(scan|deepsearch|rescan|checklink|cekurl|shortlink|qr|translate|runtime|quotes|fact|motivasi|help|clearhistory|system|maintenance|block|unblock)(\s|$)/
const EX_QUOTES = ['Mulai saja dulu, rapikan sambil jalan.', 'Hasil besar datang dari kebiasaan kecil yang diulang.', 'Gagal itu data, bukan vonis.', 'Pelan tidak apa-apa, asal tidak berhenti.', 'Fokus pada langkah berikutnya, bukan seluruh tangga.']
const EX_FACTS = ['Madu yang disimpan dengan baik hampir tidak pernah basi.', 'Gurita punya tiga jantung.', 'Secara botani, pisang termasuk buah beri.', 'Jantung udang terletak di kepalanya.', 'Sidik lidah manusia unik, seperti sidik jari.']
const EX_MOTIV = ['Kamu sudah sejauh ini, lanjutkan.', 'Satu preset lagi, satu ide lagi.', 'Capek boleh, menyerah jangan.', 'Hari ini cukup lakukan yang bisa kamu lakukan.', 'Konsisten mengalahkan sempurna.']
async function handleExtra(sock, m, jid) {
  const raw = String(m?.message?.conversation ?? m?.message?.extendedTextMessage?.text ?? '').trim()
  const cmd = raw.split(/\s+/)[0].toLowerCase()
  const arg = raw.slice(cmd.length).trim()
  const sender = exSender(m, jid)
  const isOwn = allowedIds().includes(sender)
  const say = (t) => sock.sendMessage(jid, { text: t })
  const react = (t) => sock.sendMessage(jid, { react: { text: t, key: m.key } }).catch(() => undefined)
  const bad = async (fmt) => { await say('\u26A0\uFE0F Format: ' + fmt); await react('\u274C') }
  if (['.clearhistory', '.system', '.maintenance', '.block', '.unblock'].includes(cmd) && !isOwn) { await sendDenied(sock, jid); return }
  if (!isOk(sender)) { await sendDenied(sock, jid); return }
  const isUrl = /^https?:\/\/\S+$/i.test(arg)
  const pick = (a) => a[Math.floor(Math.random() * a.length)]
  const chk = async (u) => {
    try {
      let r = await fetch(u, { method: 'HEAD', redirect: 'follow', signal: AbortSignal.timeout(8000) })
      if (r.status === 405 || r.status === 403) r = await fetch(u, { redirect: 'follow', signal: AbortSignal.timeout(8000) })
      return r.status
    } catch { return 0 }
  }
  await react('\u{1F550}')
  try {
    if (cmd === '.runtime' || cmd === '.system') {
      const up = Math.floor(process.uptime())
      const t = Math.floor(up / 3600) + 'j ' + Math.floor((up % 3600) / 60) + 'm ' + (up % 60) + 'd'
      const lines = ['\u23F1\uFE0F Uptime : ' + t]
      if (cmd === '.system') lines.push('\u{1F4BE} RAM : ' + Math.round(process.memoryUsage().rss / 1048576) + ' MB', '\u{1F5A5}\uFE0F Node : ' + process.version, '\u{1F513} Mode : ' + (waPublic ? 'Public' : 'Self'), '\u{1F6E0}\uFE0F Maintenance : ' + (exSt.maint ? 'On' : 'Off'), '\u26D4 Diblokir : ' + exSt.blocked.length)
      await say(exCard(cmd === '.system' ? '\u{1F5A5}\uFE0F SYSTEM' : '\u23F1\uFE0F RUNTIME', lines))
    } else if (cmd === '.quotes' || cmd === '.fact' || cmd === '.motivasi') {
      const a = cmd === '.quotes' ? EX_QUOTES : cmd === '.fact' ? EX_FACTS : EX_MOTIV
      await say(exCard(cmd === '.quotes' ? '\u{1F4AC} KUTIPAN' : cmd === '.fact' ? '\u{1F9E0} FAKTA MENARIK' : '\u{1F525} MOTIVASI', [pick(a)]))
    } else if (cmd === '.help') {
      await handleMenuCmd(sock, m, jid)
    } else if (cmd === '.scan') {
      if (!isUrl) return bad('.scan <link video>')
      await handleFindCmd(sock, { ...m, message: { conversation: '.find ' + arg } }, jid)
    } else if (cmd === '.deepsearch') {
      if (!isUrl) return bad('.deepsearch <link video>')
      forceFresh.add(arg); deepSet.add(arg)
      await handleFindCmd(sock, { ...m, message: { conversation: '.find ' + arg } }, jid)
    } else if (cmd === '.rescan') {
      await handleUlang(sock, m, jid)
    } else if (cmd === '.checklink' || cmd === '.cekurl') {
      if (!isUrl) return bad(cmd + ' <link>')
      const st = await chk(arg)
      const ok = st >= 200 && st < 400
      await say(exCard(ok ? '\u2705 LINK AKTIF' : '\u26A0\uFE0F LINK BERMASALAH', ['\u{1F517} ' + arg.slice(0, 60), '\u{1F4E1} Status HTTP : ' + (st || 'tidak terhubung'), '\u{1F4CB} Hasil : ' + (ok ? 'Bisa dibuka' : 'Tidak bisa dibuka atau sudah mati')]))
    } else if (cmd === '.shortlink') {
      if (!isUrl) return bad('.shortlink <link>')
      const r = await fetch('https://is.gd/create.php?format=simple&url=' + encodeURIComponent(arg), { signal: AbortSignal.timeout(10000) })
      const t = (await r.text()).trim()
      if (!/^https?:\/\//.test(t)) throw new Error(t.slice(0, 80))
      await say(exCard('\u{1F517} LINK PENDEK', [t]))
    } else if (cmd === '.qr') {
      if (!arg) return bad('.qr <teks atau link>')
      const Q = await import('qrcode')
      const toBuf = Q.toBuffer || Q.default?.toBuffer
      const buf = await toBuf(arg.slice(0, 500), { width: 512, margin: 2 })
      await sock.sendMessage(jid, { image: buf, caption: '\u{1F4F1} QR Code\n' + arg.slice(0, 200) })
    } else if (cmd === '.translate') {
      let to = 'id'
      let txt = arg
      const mm = arg.match(/^([a-z]{2})\s+([\s\S]+)/i)
      if (mm) { to = mm[1].toLowerCase(); txt = mm[2] }
      if (!txt) return bad('.translate [kode bahasa] <teks>')
      const r = await fetch('https://api.mymemory.translated.net/get?q=' + encodeURIComponent(txt.slice(0, 400)) + '&langpair=Autodetect|' + to, { signal: AbortSignal.timeout(10000) })
      const j = await r.json()
      const out = j?.responseData?.translatedText
      if (!out) throw new Error('terjemahan kosong')
      await say(exCard('\u{1F310} TERJEMAHAN (' + to + ')', [out]))
    } else if (cmd === '.clearhistory') {
      if (arg.toLowerCase() !== 'ya') { await say(exCard('\u26A0\uFE0F HAPUS RIWAYAT', ['Semua riwayat pencarian akan dihapus.', '', 'Ketik .clearhistory ya untuk lanjut.'])); await react('\u26A0\uFE0F'); return }
      const { error } = await sb.from('wa_history').delete().eq('owner', WA_OWNER)
      if (error) throw new Error(error.message)
      await say(exCard('\u{1F5D1}\uFE0F RIWAYAT DIHAPUS', ['Riwayat pencarian berhasil dihapus.']))
    } else if (cmd === '.maintenance') {
      if (!/^(on|off)$/i.test(arg)) return bad('.maintenance on|off')
      exSt.maint = arg.toLowerCase() === 'on'
      exSave()
      await say(exCard('\u{1F6E0}\uFE0F MAINTENANCE', ['Mode : ' + (exSt.maint ? 'On (hanya owner dilayani)' : 'Off')]))
    } else if (cmd === '.block' || cmd === '.unblock') {
      const num = arg.replace(/\D/g, '')
      if (num.length < 8) return bad(cmd + ' <nomor, contoh 62812xxxx>')
      if (cmd === '.block' && allowedIds().includes(num)) { await say('\u26A0\uFE0F Owner tidak bisa diblokir.'); await react('\u274C'); return }
      exSt.blocked = exSt.blocked.filter((x) => x !== num)
      if (cmd === '.block') exSt.blocked.push(num)
      exSave()
      await say(exCard(cmd === '.block' ? '\u26D4 DIBLOKIR' : '\u2705 BLOKIR DIBUKA', ['Nomor : ' + num]))
    }
    await react('\u2705')
  } catch (e) {
    log(cmd + ' gagal:', e?.message ?? e)
    await say(exCard('\u26A0\uFE0F ' + cmd.toUpperCase() + ' \u2014 GAGAL', ['Perintah tidak dapat diproses.', '\u{1F50E} Alasan : ' + String(e?.message ?? e).slice(0, 60)])).catch(() => undefined)
    await react('\u274C')
  }
}

const autoSeen = new Map()
function autoFind(sock, m, jid) {
  const text = String(m?.message?.conversation ?? m?.message?.extendedTextMessage?.text ?? '').trim()
  if (!text || text.startsWith('.')) return false
  const hit = text.match(/https?:\/\/(?:[\w-]+\.)*tiktok\.com\/\S+/i)
  if (!hit) return false
  if (m?.key?.fromMe && text !== hit[0]) return false
  const url = hit[0].replace(/[)\].,!?]+$/, '')
  const numOf = (x) => String(x ?? '').split('@')[0].split(':')[0]
  const own = String(WA_PHONE ?? '').replace(/\D/g, '')
  const sender = m?.key?.fromMe ? own : numOf(m?.key?.participantAlt || m?.key?.remoteJidAlt || m?.key?.participant || jid)
  if (!isOk(sender)) return false
  const now = Date.now()
  const key = jid + '|' + url
  if (now - (autoSeen.get(key) ?? 0) < 60000) return true
  autoSeen.set(key, now)
  if (autoSeen.size > 500) for (const [k, t] of autoSeen) if (now - t > 60000) autoSeen.delete(k)
  handleFindCmd(sock, { ...m, message: { conversation: '.find ' + url } }, jid).catch((e) => log('Auto-find gagal:', e?.message ?? e))
  return true
}

async function handleFindCmd(sock, m, jid) {
  const own = String(WA_PHONE ?? '').replace(/\D/g, '')
  const numOf = (x) => String(x ?? '').split('@')[0].split(':')[0]
  const sender = m?.key?.fromMe ? own : numOf(m?.key?.participantAlt || m?.key?.remoteJidAlt || m?.key?.participant || jid)
  if (!canUse(sender)) {
    log('.Find/.cari diabaikan, pengirim bukan pemilik:', jid)
    await sendDenied(sock, jid)
    return
  }
  const react = (t) => sock.sendMessage(jid, { react: { text: t, key: m.key } }).catch(() => undefined)
  const say = (t) => sock.sendMessage(jid, { text: t })
  const raw = String(m?.message?.conversation ?? m?.message?.extendedTextMessage?.text ?? '').trim()
  const cmd = raw.split(/\s+/)[0].toLowerCase()
  const arg = raw.slice(cmd.length).trim()
  try {
    await react('🕑')
    if (cmd === '.find') {
      if (!/^https?:\/\//i.test(arg)) {
        await say('⚠️ Format: .find https://www.tiktok.com/...')
        await react('❌')
        return
      }
      let found = null
      let fromCache = false
      try { found = forceFresh.delete(arg) ? null : await waKvGet(waFindKey(arg)) } catch {}
      if (found) {
        waIncr('wa_cache_hit')
        fromCache = true
      } else {
        found = await waRetry(() => waFindPresets(arg))
        waKvSet(waFindKey(arg), found, found.presets.length > 0 ? 3600 : 600).catch(() => undefined)
      }
      waIncr('wa_find')
      const { video, presets: all } = found
      lastFind.set(jid, arg)
      const counts = await waReportCounts(all.map((p) => p.url)).catch(() => ({}))
      const visible = all.filter((p) => (counts[p.url] ?? 0) < WA_REPORT_HIDE)
      const hl = await Promise.race([
        waFilterAlive(visible),
        new Promise((r) => setTimeout(() => r({ alive: visible, dead: [] }), 3000)),
      ])
      const okSet = new Set(hl.alive.map((p) => p.url))
      let shown = visible.filter((p) => okSet.has(p.url)).slice(0, WA_MAX_PRESETS)
    let traceNote = ''
    if ((deepSet.delete(arg) || shown.length === 0) && video?.author && video.author !== 'Unknown') {
      await react('🔎')
      try {
        const tr = await waTrace(arg, video.author)
        const tp = (tr.presets ?? []).filter((p) => /^https?:\/\//i.test(p.url))
        if (tp.length > 0) {
          shown = [...shown, ...tp.filter((p) => !shown.some((x) => x.url === p.url))].slice(0, WA_MAX_PRESETS).map((p) => ({ url: p.url, author: video.author, source: 'creator', srcLabel: p.origin === 'post' ? 'Creator Post' : 'Creator Profile' }))
        } else {
          traceNote = 'Penelusuran kreator: ' + (WA_TRACE_NOTE[tr.failure] ?? 'tidak ada preset yang terverifikasi')
        }
      } catch (e) { log('Penelusuran kreator gagal:', e?.message ?? e) }
    }
      waIncr(shown.length === 0 ? 'wa_find_empty' : 'wa_find_ok')
      waRememberFind(arg, video, shown)
      const head = [
        `🎬 *@${String(video.author).replace(/^@/, '')}*`,
        `👁 ${waFmt(video.views)} · ❤️ ${waFmt(video.likes)} · 💬 ${waFmt(video.comments)}`,
      ]
      if (video.musicTitle) head.push(`🎵 ${video.musicTitle}`)
      const cr = shown.length > 0 ? buildFindCaption(video, arg, shown) : { text: buildNotFoundCaption(video, arg, all.length > 0, traceNote), extra: '' }
      let sent = await waSendMediaCard(sock, jid, video, cr.text, shown.length === 1 ? shown[0].url : null, shown.length)
      if (!sent && fromCache) {
        try {
          const fresh = await waFindPresets(arg)
          sent = await waSendMediaCard(sock, jid, fresh.video, cr.text, shown.length === 1 ? shown[0].url : null, shown.length)
          waKvSet(waFindKey(arg), fresh, fresh.presets.length > 0 ? 3600 : 600).catch(() => undefined)
        } catch (e) { log('Ambil ulang video gagal:', e?.message ?? e) }
      }
      if (sent) head.length = 0
      if (shown.length === 0) {
        if (head.length > 0) await say(head.join('\n'))
        if (!sent) await say(cr.text)
      } else {
        if (sent) {
        if (cr.extra) await say(cr.extra)
      } else {
        await say(cr.text + (cr.extra ? '\n' + cr.extra : ''))
      }
      }
    } else {
      if (!arg) {
        await say('⚠️ Format: .cari kata kunci')
        await react('❌')
        return
      }
      let items = null
      try { items = await waKvGet(waQueryKey(arg)) } catch {}
      if (!items) {
        const json = await waRetry(() => waCallApi('/api/search', { q: arg }))
        const list = Array.isArray(json.items) ? json.items : []
        items = list
          .map((it) => ({
            id: String(it.id || it.aweme_id || ''),
            url: String(it.url || it.share_url || ''),
            title: typeof it.title === 'string' && it.title ? it.title : 'Tanpa Judul',
            author: typeof it.author === 'object' && it.author !== null ? String(it.author.uniqueId || it.author.unique_id || 'Anonim') : String(it.author || 'Anonim'),
            platform: String(it.platform || 'TikTok'),
          }))
          .filter((it) => /^https?:\/\//i.test(it.url))
        waKvSet(waQueryKey(arg), items, 900).catch(() => undefined)
      }
      waIncr('wa_search')
      waKvSet('walastq:wa', items, 3600).catch(() => undefined)
      if (items.length === 0) {
        await say([
          '╭─「 🔎 HASIL PENCARIAN 」─╮',
          '',
          `Kata kunci : ${arg}`,
          'Ditemukan : 0 hasil',
          '',
          'Coba kata kunci lain.',
          '',
          '╰─ ZFINDER — PRESET FINDER ─╯',
        ].join('\n'))
      } else {
        const list = items.slice(0, 40)
        const per = 10
        for (let s = 0; s < list.length; s += per) {
          const out = []
          if (s === 0) out.push('╭─「 🔎 HASIL PENCARIAN 」─╮', '', `Kata kunci : ${arg}`, `Ditemukan : ${items.length} hasil${items.length > list.length ? ' (ditampilkan ' + list.length + ')' : ''}`, '')
          list.slice(s, s + per).forEach((it, k) => {
            out.push(`┌─ ${s + k + 1} ───────────`, `│ 🎬 ${String(it.title).slice(0, 80)}`, `│ 👤 @${it.author} · ${it.platform}`, `│ 🔗 ${it.url}`, '└──────────────', '')
          })
          if (s + per >= list.length) out.push('Pilih dengan .pilih <nomor> untuk mencari preset-nya.', '', '╰─ ZFINDER — PRESET FINDER ─╯')
          await say(out.join('\n'))
        }
      }
    }
    await react('✅')
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    const friendly = /aborted|timeout|timed out|fetch failed|econn|etimedout/i.test(msg) ? 'Server pencari sedang lambat atau tidak merespons. Coba kirim ulang sebentar lagi.' : msg
    await say('⚠️ ' + friendly).catch(() => undefined)
    await react('❌')
  }
}

// ---- Perintah .history / .fav / .favs / .delfav / .report (khusus owner) ----
const WA_OWNER = 'wa'
const WA_REPORT_UID = -1
const WA_MAX_FAV = 30
const waLastKey = () => 'walast:' + WA_OWNER
function waRememberFind(videoUrl, video, shown) {
  waKvSet(waLastKey(), { videoUrl, author: video.author, shown: shown.map((p) => ({ url: p.url, author: p.author })) }, 48 * 3600).catch(() => undefined)
  sb.from('wa_history')
    .upsert({ owner: WA_OWNER, id: waSha(waNorm(videoUrl)).slice(0, 10), video_url: videoUrl, author: video.author, title: video.musicTitle || '', presets: shown.length, found_at: new Date().toISOString() }, { onConflict: 'owner,id' })
    .then(() => undefined, () => undefined)
}
async function waFavList() {
  const { data, error } = await sb.from('wa_favorites').select('id,url,author,video_url').eq('owner', WA_OWNER).order('created_at', { ascending: false }).limit(WA_MAX_FAV)
  if (error) throw new Error(error.message)
  return data ?? []
}
async function handleListCmd(sock, m, jid) {
  const own = String(WA_PHONE ?? '').replace(/\D/g, '')
  const numOf = (x) => String(x ?? '').split('@')[0].split(':')[0]
  const sender = m?.key?.fromMe ? own : numOf(m?.key?.participantAlt || m?.key?.remoteJidAlt || m?.key?.participant || jid)
  if (!allowedIds().includes(sender)) {
    log('.History/.fav diabaikan, pengirim bukan pemilik:', jid)
    await sendDenied(sock, jid)
    return
  }
  const react = (t) => sock.sendMessage(jid, { react: { text: t, key: m.key } }).catch(() => undefined)
  const say = (t) => sock.sendMessage(jid, { text: t })
  const raw = String(m?.message?.conversation ?? m?.message?.extendedTextMessage?.text ?? '').trim()
  const cmd = raw.split(/\s+/)[0].toLowerCase()
  const arg = raw.slice(cmd.length).trim()
  const n = parseInt(arg, 10)
  const bad = async (t) => {
    await say(t)
    await react('❌')
  }
  try {
    await react('🕑')
    if (cmd === '.history') {
      const { data, error } = await sb.from('wa_history').select('video_url,author,title,presets,found_at').eq('owner', WA_OWNER).order('found_at', { ascending: false }).limit(10)
      if (error) throw new Error(error.message)
      if (!data || data.length === 0) {
        await say('🕘 Riwayat masih kosong.')
      } else {
        const out = ['╭─「 🕘 RIWAYAT TERAKHIR 」─╮', '']
        data.forEach((h, i) => {
          out.push(`┌─ ${i + 1} ───────────`, `│ 👤 @${String(h.author || '-').replace(/^@/, '')}`, `│ 🎵 ${h.title ? String(h.title).slice(0, 40) : '-'}`, `│ 📦 ${h.presets} preset · ${String(h.found_at).slice(0, 10)}`, `│ 🔗 ${h.video_url}`, '└──────────────', '')
        })
        await say(out.join('\n'))
      }
    } else if (cmd === '.favs') {
      const favs = await waFavList()
      if (favs.length === 0) {
        await say('⭐ Favorit masih kosong. Simpan dengan .fav <nomor> setelah .find.')
      } else {
        const out = [`╭─「 ⭐ FAVORIT (${favs.length}) 」─╮`, '']
        favs.forEach((f, i) => {
          out.push(`┌─ ${i + 1} ───────────`, `│ 👤 @${String(f.author || '-').replace(/^@/, '')}`, `│ 🔗 ${f.url}`, '└──────────────', '')
        })
        out.push('Hapus dengan .delfav <nomor>.', '', '╰─ ZFINDER — PRESET FINDER ─╯')
        await say(out.join('\n'))
      }
    } else if (cmd === '.delfav') {
      const favs = await waFavList()
      if (!Number.isInteger(n) || n < 1 || n > favs.length) return await bad(`⚠️ Format: .delfav <nomor>${favs.length ? ' (1-' + favs.length + ')' : ''}. Lihat daftar dengan .favs`)
      const { error } = await sb.from('wa_favorites').delete().eq('owner', WA_OWNER).eq('id', favs[n - 1].id)
      if (error) throw new Error(error.message)
      await say(`🗑 Favorit nomor ${n} dihapus.`)
    } else if (cmd === '.fav') {
      const last = await waKvGet(waLastKey())
      if (!last || !last.shown || last.shown.length === 0) return await bad('⚠️ Belum ada hasil. Jalankan .find <link> dulu.')
      if (!Number.isInteger(n) || n < 1 || n > last.shown.length) return await bad(`⚠️ Format: .fav <nomor 1-${last.shown.length}>`)
      const p = last.shown[n - 1]
      const id = waSha(p.url).slice(0, 10)
      const ex = await sb.from('wa_favorites').select('id').eq('owner', WA_OWNER).eq('id', id).maybeSingle()
      if (ex.data) return await bad('⭐ Preset ini sudah ada di favorit.')
      const cnt = await sb.from('wa_favorites').select('id', { count: 'exact', head: true }).eq('owner', WA_OWNER)
      if ((cnt.count ?? 0) >= WA_MAX_FAV) return await bad(`⚠️ Favorit penuh (maksimal ${WA_MAX_FAV}). Hapus dulu dengan .delfav <nomor>.`)
      const { error } = await sb.from('wa_favorites').insert({ owner: WA_OWNER, id, url: p.url, video_url: last.videoUrl, author: p.author || last.author || '' })
      if (error) throw new Error(error.message)
      await say(`⭐ Preset ${n} disimpan ke favorit.`)
    } else if (cmd === '.report') {
      const last = await waKvGet(waLastKey())
      if (!last || !last.shown || last.shown.length === 0) return await bad('⚠️ Belum ada hasil. Jalankan .find <link> dulu.')
      if (!Number.isInteger(n) || n < 1 || n > last.shown.length) return await bad(`⚠️ Format: .report <nomor 1-${last.shown.length}>`)
      const p = last.shown[n - 1]
      const { data, error } = await sb.rpc('bot_add_report', {
        p_id: waSha(p.url).slice(0, 10),
        p_url: p.url,
        p_video_url: last.videoUrl ?? '',
        p_author: p.author || last.author || '',
        p_user: WA_REPORT_UID,
        p_now: new Date().toISOString(),
      })
      if (error) throw new Error(error.message)
      const row = Array.isArray(data) ? data[0] : null
      if (!row) return await bad('⚠️ Laporan tidak dapat diproses.')
      await say(row.r_added ? `🚩 Laporan dicatat untuk preset ${n} (${row.r_count} laporan). Preset disembunyikan mulai ${WA_REPORT_HIDE} laporan.` : `🚩 Preset ${n} sudah pernah dilaporkan dari WhatsApp (${row.r_count} laporan).`)
    }
    await react('✅')
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    await say('⚠️ ' + msg).catch(() => undefined)
    await react('❌')
  }
}

// ---- Kirim video/gambar hasil .find, dan perintah .pilih ----
const WA_MAX_MEDIA = 50 * 1024 * 1024
async function waFetchBuf(url) {
  try {
    const host = new URL(url).hostname
    const referer = host.includes('snaptik') ? 'https://snaptik.fit/' : 'https://www.tiktok.com/'
    const res = await fetch(url, {
      redirect: 'follow',
      headers: {
        Referer: referer,
        Origin: referer.replace(/\/$/, ''),
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
        Accept: '*/*',
      },
      signal: AbortSignal.timeout(60000),
    })
    if (!res.ok) { log('Unduh media gagal: HTTP', res.status); return null }
    const len = Number(res.headers.get('content-length') || 0)
    if (len > WA_MAX_MEDIA) {
      log('Media terlalu besar:', len)
      res.body?.cancel().catch(() => undefined)
      return null
    }
    const buf = Buffer.from(await res.arrayBuffer())
    return buf.length > 0 && buf.length <= WA_MAX_MEDIA ? buf : null
  } catch (e) {
    log('Unduh media gagal:', e?.message ?? e)
    return null
  }
}
async function waSendMediaCard(sock, jid, video, caption, openUrl, found = true) {
  try {
    if (!video?.playUrl || typeof lib.prepareWAMessageMedia !== 'function' || typeof lib.generateWAMessageFromContent !== 'function') throw new Error('kartu video tidak tersedia')
    const buf = await waFetchBuf(video.playUrl)
    if (!buf) throw new Error('video tidak terunduh')
    const media = await lib.prepareWAMessageMedia({ video: buf, mimetype: 'video/mp4' }, { upload: sock.waUploadToServer })
    const row = (title, description) => ({ title, description, id: title.split(' ')[0] })
    
    const cnt = found === true ? 1 : Number(found) || 0
    const act = (title, description, id) => ({ title, description, id })
    const nP = Math.min(cnt, 3)
    const sections = [{
      title: '\u{1F4CB} FITUR TERKAIT',
      rows: [
        ...(openUrl ? [act('\u{1F517} Link preset', 'Kirim link preset', '.link ' + openUrl)] : []),
        ...Array.from({ length: nP }, (_, k) => act('\u{1F4BE} Simpan preset' + (nP > 1 ? ' ' + (k + 1) : ''), 'Simpan ke favorit', '.fav ' + (k + 1))),
        act('\u2B50 Favorit', 'Lihat daftar favorit', '.favs'),
        act('\u{1F558} Riwayat', 'Riwayat pencarian terakhir', '.history'),
        ...Array.from({ length: nP }, (_, k) => act('\u{1F6A8} Laporkan' + (nP > 1 ? ' ' + (k + 1) : ''), 'Laporkan preset mati', '.report ' + (k + 1))),
      ],
    }]
    const btn = (n, o) => ({ name: n, buttonParamsJson: JSON.stringify(o) })
    const buttons = [btn('single_select', { title: '📋 Fitur Terkait', sections })]
    if (openUrl) buttons.push(btn('cta_url', { display_text: '🔗 Buka Preset', url: openUrl, merchant_url: openUrl }))
    if (openUrl) buttons.push(btn('cta_copy', { display_text: '\u{1F4CB} Salin Link', copy_code: openUrl }))
    const tbl = cnt > 0 ? '\n\n' + [
      '┏━━━━━━━━━━━━━━━━━━━━┓',
      ' No │ Aksi',
      ' 1  │ \u{1F517} Link preset',
      ' 2  │ \u2B50 Favorit',
      ' 3  │ \u{1F558} Riwayat',
      ' 4  │ \u{1F6A8} Laporkan',
      ' 5  │ \u{1F4CB} FITUR TERKAIT',
      '┗━━━━━━━━━━━━━━━━━━━━┛',
    ].join('\n') : ''
    buttons.push(btn('quick_reply', { display_text: '\u{1F504} Cari ulang', id: '.ulang' }))
    const qr = (text, id) => buttons.push(btn('quick_reply', { display_text: text, id }))
    if (cnt > 0) {
      qr('\u2B50 Favorit', cnt === 1 ? '.fav 1' : '.favs')
      qr('\u{1F558} Riwayat', '.history')
      if (cnt === 1) qr('\u{1F6A8} Laporkan', '.report 1')
    }
    const mk = () => {
      const FIX = ['\u{1F4CB} Fitur Terkait', '\u{1F504} Cari ulang', '\u2B50 Favorit', '\u{1F558} Riwayat']
      const rows = buttons.map((bt, i) => { let p = {}; try { p = JSON.parse(bt.buttonParamsJson) } catch {} ; return ' ' + (i + 1) + '  \u2502 ' + (p.display_text || p.title || '') })
      return '\n\n' + ['\u250F' + '\u2501'.repeat(20) + '\u2513', ' No \u2502 Aksi', ...FIX.map((x, i) => ' ' + (i + 1) + '  \u2502 ' + x), '\u2517' + '\u2501'.repeat(20) + '\u251B'].join('\n')
    }
    const keep4 = buttons.filter((bt) => { let p = {}; try { p = JSON.parse(bt.buttonParamsJson) } catch {} ; return bt.name === 'single_select' || /Cari ulang|Favorit|Riwayat/.test(p.display_text || '') })
    buttons.splice(0, buttons.length, ...keep4)
    const I = lib.proto.Message.InteractiveMessage
    const content = {
      viewOnceMessage: {
        message: {
          messageContextInfo: { deviceListMetadata: {}, deviceListMetadataVersion: 2 },
          interactiveMessage: I.create({
            header: I.Header.create({ title: '', hasMediaAttachment: true, ...media }),
            body: I.Body.create({ text: (() => { const t = mk(); return caption.length + t.length <= 1500 ? caption + t : caption })() }),
            footer: I.Footer.create({ text: 'ZFinder · Preset Finder' }),
            nativeFlowMessage: I.NativeFlowMessage.create({ buttons, messageParamsJson: '' }),
          }),
        },
      },
    }
    const msg = lib.generateWAMessageFromContent(jid, content, { userJid: sock.user?.id })
    await sock.relayMessage(jid, msg.message, {
      messageId: msg.key.id,
      additionalNodes: [{ tag: 'biz', attrs: {}, content: [{ tag: 'interactive', attrs: { type: 'native_flow', v: '1' }, content: [{ tag: 'native_flow', attrs: { v: '9', name: 'mixed' } }] }] }],
    })
    return true
  } catch (e) {
    log('Kartu video gagal:', e?.message ?? e)
    return waSendMedia(sock, jid, video, caption)
  }
}

async function waSendMedia(sock, jid, video, caption) {
  if (video.playUrl) {
    const buf = await waFetchBuf(video.playUrl)
    if (buf) {
      try {
        await sock.sendMessage(jid, { video: buf, caption, mimetype: 'video/mp4' })
        return true
      } catch (e) {
        log('Kirim video gagal:', e?.message ?? e)
      }
    }
  }
  if (video.cover) {
    const buf = await waFetchBuf(video.cover)
    if (buf) {
      try {
        await sock.sendMessage(jid, { image: buf, caption })
        return true
      } catch (e) {
        log('Kirim cover gagal:', e?.message ?? e)
      }
    }
  }
  return false
}
async function handlePilih(sock, m, jid) {
  const own = String(WA_PHONE ?? '').replace(/\D/g, '')
  const numOf = (x) => String(x ?? '').split('@')[0].split(':')[0]
  const sender = m?.key?.fromMe ? own : numOf(m?.key?.participantAlt || m?.key?.remoteJidAlt || m?.key?.participant || jid)
  if (!isOk(sender)) {
    log('.Pilih diabaikan, pengirim bukan pemilik:', jid)
    await sendDenied(sock, jid)
    return
  }
  const raw = String(m?.message?.conversation ?? m?.message?.extendedTextMessage?.text ?? '').trim()
  const n = parseInt(raw.split(/\s+/)[1], 10)
  let items = null
  try { items = await waKvGet('walastq:wa') } catch {}
  const pick = Array.isArray(items) && Number.isInteger(n) ? items[n - 1] : null
  if (!pick) {
    await sock.sendMessage(jid, { text: '⚠️ Format: .pilih <nomor>. Jalankan .cari <kata> dulu.' })
    await sock.sendMessage(jid, { react: { text: '❌', key: m.key } }).catch(() => undefined)
    return
  }
  await handleFindCmd(sock, { ...m, message: { conversation: '.find ' + pick.url } }, jid)
}

async function sendMenuCard(sock, jid, name, own, bodyText) {
  try {
    if (typeof lib.generateWAMessageFromContent !== 'function') throw new Error('generateWAMessageFromContent tidak tersedia')
    const row = (title, description) => ({ title, description, id: title.split(' ')[0] })
    const sections = [
{ title: 'Pencarian', rows: [row('.find <link>', 'Cari preset dari link video'), row('.cari <kata kunci>', 'Cari preset lewat kata kunci'), row('.tv', 'Template TemplateViral'), row('.film <judul>', 'Cari film/serial TMDb'), row('.lk21', 'Film terbaru LK21 (ketik .lk21 <judul> / .lk21 series)'), row('.pilih <nomor>', 'Pilih hasil pencarian')] },
      { title: 'Koleksi', rows: [row('.history', 'Riwayat pencarian terakhir'), row('.fav <nomor>', 'Simpan ke favorit'), row('.favs', 'Lihat daftar favorit'), row('.delfav <nomor>', 'Hapus dari favorit'), row('.report <nomor>', 'Laporkan preset mati')] },
      { title: 'Sistem', rows: [row('.bot', 'Info bot'), row('.ping', 'Cek kecepatan respons'), row('.menu', 'Tampilkan menu ini')] },
      { title: 'Owner', rows: [row('.addowner <nomor>', 'Tambah owner'), row('.delowner <nomor>', 'Hapus owner')] },
    ]
    const tambah = (judul, daftar) => {
      let sec = sections.find((x) => x.title === judul)
      if (!sec) { sec = { title: judul, rows: [] }; sections.splice(sections.length - 1, 0, sec) }
      for (const [t, d] of daftar) sec.rows.push(row(t, d))
    }
    tambah('Pencarian', [['.scan <link>', 'Pindai preset dari link video'], ['.deepsearch <link>', 'Pencarian lebih dalam'], ['.rescan', 'Ulangi pencarian terakhir'], ['.checklink <link>', 'Cek link masih aktif']])
    tambah('Utilitas', [['.cekurl <link>', 'Cek status URL'], ['.shortlink <link>', 'Perpendek link'], ['.qr <teks>', 'Buat QR code'], ['.translate <teks>', 'Terjemahkan teks'], ['.runtime', 'Lama bot aktif'], ['.help', 'Bantuan']])
    tambah('Hiburan', [['.quotes', 'Kutipan acak'], ['.fact', 'Fakta acak'], ['.motivasi', 'Kata penyemangat']])
    tambah('Owner', [['.clearhistory', 'Hapus riwayat pencarian'], ['.system', 'Info sistem'], ['.maintenance on/off', 'Mode perbaikan'], ['.block <nomor>', 'Blokir nomor'], ['.unblock <nomor>', 'Buka blokir']])
    const btn = (n, o) => ({ name: n, buttonParamsJson: JSON.stringify(o) })
    const buttons = [btn('single_select', { title: '📋 Pilih Menu', sections })]
    buttons.push(btn('quick_reply', { display_text: '\u{1F464} Owner', id: '.owner' }))
    buttons.push(btn('quick_reply', { display_text: '🏓 Ping', id: '.ping' }))
    const site = process.env.WEBSITE_URL
    if (site) buttons.push(btn('cta_url', { display_text: '🌐 Website', url: site, merchant_url: site }))
    const I = lib.proto.Message.InteractiveMessage
    const content = {
      viewOnceMessage: {
        message: {
          messageContextInfo: { deviceListMetadata: {}, deviceListMetadataVersion: 2 },
          interactiveMessage: I.create({
            header: I.Header.create({ title: '', hasMediaAttachment: false }),
            body: I.Body.create({ text: bodyText }),
            footer: I.Footer.create({ text: 'ZFinder · Preset Finder' }),
            nativeFlowMessage: I.NativeFlowMessage.create({ buttons, messageParamsJson: '' }),
          }),
        },
      },
    }
    const msg = lib.generateWAMessageFromContent(jid, content, { userJid: sock.user?.id })
    await sock.relayMessage(jid, msg.message, {
      messageId: msg.key.id,
      additionalNodes: [{ tag: 'biz', attrs: {}, content: [{ tag: 'interactive', attrs: { type: 'native_flow', v: '1' }, content: [{ tag: 'native_flow', attrs: { v: '9', name: 'mixed' } }] }] }],
    })
    return true
  } catch (e) {
    log('.Menu tombol gagal:', e?.message ?? e)
    return false
  }
}

async function handleMenuCmd(sock, m, jid) {
  const own = String(WA_PHONE ?? '').replace(/\D/g, '')
  const numOf = (x) => String(x ?? '').split('@')[0].split(':')[0]
  const sender = m?.key?.fromMe ? own : numOf(m?.key?.participantAlt || m?.key?.remoteJidAlt || m?.key?.participant || jid)
  if (!isOk(sender)) {
    log('.Menu diabaikan, pengirim bukan pemilik:', jid)
    await sendDenied(sock, jid)
    return
  }
  const react = (t) => sock.sendMessage(jid, { react: { text: t, key: m.key } }).catch(() => undefined)
  try {
    await react('🕑')
    const up = Math.floor(process.uptime())
    const upTxt = Math.floor(up / 3600) + 'j ' + Math.floor((up % 3600) / 60) + 'm'
    const name = String(m?.pushName || 'Owner').slice(0, 30)
    const box = (t, a) => ['\u250C\u2500 \u3014 ' + t + ' \u3015', ...a.map((x) => '\u2502 \u25E6 ' + x), '\u2514' + '\u2500'.repeat(14), '']
    const lines = [
      '\u2726 ZFINDER BOT \u2726',
      '',
      `\u{1F44B} Halo, *@${name}*`,
      'Aku asisten *ZFinder.* Temukan preset Alight Motion dari berbagai platform, simpan preset favorit, lihat riwayat pencarian, dan pantau sistem langsung dari WhatsApp.',
      '',
      ...box('\u25C8 INFO BOT', ['Nama : Zfinder', `Uptime : ${upTxt}`, 'Owner : zyxell']),
...box('🔍 PENCARIAN PRESET', ['.find', '.cari', '.pilih', '.tv', '.tv <kata>', '.film', '.film <judul>', '.lk21', '.lk21 <judul>', '.lk21 series', '.scan', '.deepsearch', '.rescan', '.checklink']),
      ...box('⭐ KOLEKSI PRESET', ['.history', '.fav', '.favs', '.delfav', '.report']),
      ...box('🧰 UTILITAS', ['.cekurl', '.shortlink', '.qr', '.translate', '.runtime', '.help']),
      ...box('🎲 HIBURAN', ['.quotes', '.fact', '.motivasi']),
      ...box('📊 INFORMASI USER', ['.profile', '.stats', '.bot', '.ping', '.menu']),
      ...box('👑 OWNER MANAGEMENT', ['.addowner', '.delowner', '.clearhistory', '.system', '.maintenance', '.block', '.unblock', '.lk21 kirim']),
      '> \u2726 ZFinder \u00B7 Preset Finder',
      '> Search Smarter. Find Presets',
    ]
    const bannerUrl = new URL('./banner.jpg', import.meta.url)
    if (ownerFs.existsSync(bannerUrl)) {
      await sock.sendMessage(jid, { image: ownerFs.readFileSync(bannerUrl), caption: '✦ ZFINDER BOT ✦' }).catch(() => undefined)
    }
    const sent = await sendMenuCard(sock, jid, name, own, lines.join('\n'))
    if (!sent) await sock.sendMessage(jid, { text: lines.join('\n') })
    await react('✅')
  } catch (e) {
    await sock.sendMessage(jid, { text: '⚠️ ' + (e?.message ?? e) }).catch(() => undefined)
    await react('❌')
  }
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
