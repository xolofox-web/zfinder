// lib/trace.ts
// Penelusuran sumber preset lewat profil kreator (dipakai kalau video tidak mencantumkan preset,
// atau langsung lewat /telusuri @username):
//   01 Profil TikTok       -> baca bio / tautan bio kreator
//   02 Saluran WhatsApp    -> cari tautan Saluran WhatsApp (langsung, lewat link pendek, atau halaman link-in-bio),
//                             baca nama & deskripsi publiknya
//   03 Pencocokan video    -> baca postingan dari sumber publik milik kreator, cocokkan dengan video TikTok
//                             yang dicari (skor kecocokan, lihat lib/trace-match.ts)
//   04 Penemuan preset     -> ambil URL preset dari postingan yang cocok, validasi, buang duplikat
//
// Profil TikTok, bio, dan link-in-bio hanya dibaca dari halaman PUBLIK. Postingan Saluran WhatsApp dibaca oleh
// worker terpisah (wa-worker/, jalan di HP Android lewat Termux, memakai nomor WhatsApp khusus yang mengikuti
// saluran) dan disimpan di Supabase. File ini hanya MEMBACA hasilnya (lib/trace-store.ts).
//
// Catatan penting:
// - TikTok sering memblokir permintaan dari server (IP datacenter). Karena itu profil dibaca
//   dengan beberapa cara berurutan: (a) halaman TikTok langsung, (b) layanan TikWM,
//   (c) pembaca halaman r.jina.ai. Cara pertama yang berhasil dipakai.
// - Isi POSTINGAN Saluran WhatsApp tidak tampil di halaman publik dan tidak ada API resmi untuk membacanya.
//   Karena itu wa-worker mengikuti saluran dengan nomor khusus dan menyimpan postingannya ke tabel
//   wa_channel_posts. Saluran yang baru ditemukan didaftarkan otomatis ke wa_channels (status 'pending') dan
//   diproses worker dalam hitungan menit. Selama postingan belum ada, pencocokan memakai sumber publik lain
//   milik kreator (pratinjau web Channel Telegram, t.me/s/...) kalau ada. Kalau tidak ada sama sekali,
//   pencocokan dilewati dan pengguna diberi tahu apa adanya, tanpa menebak.
// - Hasil di-cache di memori instance (profil 6 jam, postingan 30 menit, hasil akhir 30 menit; kegagalan 10 menit).
import { escapeHtml } from '@/lib/telegram'
import { checkLink, splitLinks, type LinkCheck } from '@/lib/preset-health'
import { readWhatsAppPosts } from '@/lib/trace-store'
import {
  UA,
  isPublicHost,
  canonicalUrl,
  extractPresetUrls,
  matchPosts,
  videoIdFromUrl,
  snippet,
  type ChannelPost,
  type MatchOutcome,
  type VideoInfo,
} from '@/lib/trace-match'

export type { VideoInfo, ChannelPost, MatchOutcome } from '@/lib/trace-match'
export { videoInfoFromApi } from '@/lib/trace-match'

export type StepState = 'wait' | 'run' | 'done' | 'fail' | 'skip'
export type TraceProgress = (step: 1 | 2 | 3 | 4, state: StepState) => void | Promise<void>

// Kode kegagalan: satu per kondisi yang perlu penanganan khusus.
export type FailureCode =
  | 'profile-unreadable' // profil TikTok tidak dapat dibaca
  | 'bio-no-link' // bio tidak memiliki tautan
  | 'bio-link-unreachable' // tautan bio tidak dapat dibuka
  | 'channel-not-found' // Saluran WhatsApp tidak ditemukan
  | 'posts-inaccessible' // saluran ditemukan, postingannya tidak dapat diakses
  | 'no-match' // postingan tersedia, tidak ada video yang cocok
  | 'match-no-preset' // video cocok, tidak ada URL preset
  | 'preset-unreachable' // URL preset ditemukan, tidak dapat diakses

export type PresetCandidate = {
  url: string
  state: 'alive' | 'dead' | 'unknown'
  httpStatus?: number
  origin: 'post' | 'creator' // dari postingan yang cocok, atau dari halaman/deskripsi kreator (belum terbukti cocok)
}

export type TraceStatus = {
  profile: 'ok' | 'unreadable'
  bio: 'links' | 'no-links' | 'unknown'
  bioLink: 'opened' | 'failed' | 'none'
  channel: 'found' | 'not-found'
  posts: 'read' | 'inaccessible' | 'none' | 'skipped'
  match: 'matched' | 'possible' | 'no-match' | 'skipped'
  preset: 'found' | 'unverified' | 'dead' | 'none' | 'skipped'
}

export type TraceMatchInfo = {
  level: 'exact' | 'confident' | 'possible'
  score: number // 0..1
  ambiguous: boolean
  postUrl?: string
  postedAt?: number
  postText: string // cuplikan
  source: ChannelPost['source']
  signals: string[] // catatan sinyal yang dipakai
}

export type TraceResult = {
  profile: 'ok' | 'unreadable' // profil TikTok bisa dibaca atau tidak
  via?: 'tiktok' | 'tikwm' | 'reader' | 'caption' // cara membaca profil yang berhasil ('caption' = hanya dari deskripsi video)
  bio?: string
  bioLink?: string // tautan di bio (sudah berskema https://)
  channelUrl?: string // Saluran WhatsApp (sudah dinormalkan)
  channelName?: string
  channelDescription?: string
  links: string[] // semua link yang terbaca (untuk dicari link preset-nya)
  extra: string[] // link lain milik kreator yang layak ditampilkan ke pengguna
  checked: { url: string; ok: boolean }[] // halaman yang dibuka saat penelusuran, dan apakah berhasil dibuka
  diag: string[] // catatan teknis tiap langkah (untuk admin / debugging)
  // --- pengembangan pencocokan ---
  video?: VideoInfo // video yang dicari (kosong pada penelusuran manual /telusuri)
  status: TraceStatus
  failure?: FailureCode // alasan utama kalau belum ada preset yang terverifikasi
  postsSource?: { kind: 'telegram' | 'whatsapp' | 'youtube'; url: string; count: number }
  match?: TraceMatchInfo
  presets: PresetCandidate[] // hasil utama (sudah dedupe & divalidasi); mati tidak ikut
  deadPresets: number // jumlah URL preset yang ditemukan tapi tidak dapat diakses
  unmatchedPresets: string[] // link preset di halaman kreator yang TIDAK terbukti cocok dengan video
}

// ---------- tampilan pesan (bersih, singkat, sedikit emoji) ----------
// Semua teks yang dilihat pengguna ada di bagian ini: /alur, progres, penjelasan kegagalan, dan HASIL PENELUSURAN.

const LINE = '━━━━━━━━━━━━━━━'
const R_OK = '✅'
const R_NO = '❌'
const R_WARN = '⚠️'
const R_SKIP = '➖'

export const TRACE_INFO_TEXT = [
  '🧭 <b>ALUR PENELUSURAN</b>',
  LINE,
  '👤 <b>1 · Profil TikTok</b>',
  '    ╰ Baca bio dan tautan kreator (Linktree, Lynk.id, link pendek).',
  '',
  '📢 <b>2 · Saluran WhatsApp</b>',
  '    ╰ Cari tautan saluran, catat nama dan deskripsinya.',
  '',
  '🎯 <b>3 · Cocokkan Video</b>',
  '    ╰ Cek gambar, caption, audio, waktu, dan kreator. Lagu yang sama saja tidak cukup. Hasil diberi skor.',
  '',
  '🎞 <b>4 · Temukan Preset</b>',
  '    ╰ Ambil link Alight Motion dari postingan yang cocok, buang duplikat dan link mati.',
  '',
  '⚡ <b>Langsung ke profil</b>',
  '    ╰ Kirim <code>/telusuri @username</code> atau tempel link profil TikTok.',
  LINE,
  '💡 Kalau tidak ada yang cocok, kamu diberi tahu, bukan ditebak.',
  '',
  '<b>ZFinder</b> · <i>Simple Search. Smart Discovery. Easy Access.</i>',
].join('\n')

// ---------- tampilan progres ----------

const ICON: Record<StepState, string> = { wait: '⬜', run: '⏳', done: '✅', fail: '❌', skip: '➖' }

export function renderTraceProgress(handleName: string, s: StepState[], manual = false): string {
  const st = (i: number): StepState => s[i] ?? 'wait'
  return [
    '🧭 <b>MENELUSURI PRESET</b>',
    LINE,
    `👤 <b>@${escapeHtml(handleName)}</b>  ·  ${manual ? 'Telusuri langsung' : 'Dari video'}`,
    '',
    `${ICON[st(0)]} Profil TikTok`,
    `${ICON[st(1)]} Saluran WhatsApp`,
    `${ICON[st(2)]} Cocokkan video`,
    `${ICON[st(3)]} Temukan preset`,
  ].join('\n')
}

// Penjelasan kegagalan untuk pengguna (satu-dua kalimat tiap kondisi).
export function describeFailure(code: FailureCode, handleName?: string): string {
  const who = handleName ? `<b>@${escapeHtml(handleName)}</b>` : 'kreator'
  switch (code) {
    case 'profile-unreadable':
      return `Profil ${who} tidak bisa dibaca (privat, tidak ada, atau TikTok memblokir server).`
    case 'bio-no-link':
      return `Bio ${who} tidak punya tautan, jadi tidak ada jejak ke Saluran WhatsApp.`
    case 'bio-link-unreachable':
      return `Tautan bio ${who} tidak bisa dibuka dari server. Coba buka lewat tombol di bawah.`
    case 'channel-not-found':
      return `Tautan bio ${who} sudah dicek, tapi tidak ada Saluran WhatsApp di dalamnya.`
    case 'posts-inaccessible':
      return 'Saluran ditemukan, tapi postingannya belum tersedia. Saluran baru butuh beberapa menit untuk disinkronkan, coba lagi sebentar lagi.'
    case 'no-match':
      return 'Postingan kreator terbaca, tapi tidak ada yang cocok dengan video ini.'
    case 'match-no-preset':
      return 'Postingan cocok, tapi hanya menautkan halaman lain milik kreator (mis. halaman unduhan). Buka lewat tombol di bawah.'
    case 'preset-unreachable':
      return 'Link preset ditemukan, tapi tidak bisa dibuka (kemungkinan sudah dihapus).'
  }
}

// ---------- HASIL PENELUSURAN ----------

const cut = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s)

// Jumlah pengikut dari deskripsi publik saluran ("Saluran • 11 rb pengikut • ...").
function followersOf(desc?: string): string | undefined {
  const m = desc?.match(/([\d.,]+\s*(?:rb|jt|k|m)?)\s*pengikut/i)
  return m ? m[1].replace(/\s+/g, ' ').trim() : undefined
}

function dateOf(ms?: number): string | undefined {
  if (!ms) return undefined
  return new Date(ms).toLocaleDateString('id-ID', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Jakarta' })
}

export function renderTraceResult(handleName: string, r: TraceResult): string {
  const s = r.status
  const out: string[] = []

  out.push('🔎 <b>HASIL PENELUSURAN</b>')
  out.push(LINE)
  out.push(r.video ? `🎬 TikTok  ·  👤 <b>@${escapeHtml(handleName)}</b>` : `👤 <b>@${escapeHtml(handleName)}</b>  ·  Telusuri langsung`)
  out.push('')

  // 01 · Profil
  const profileLine =
    r.profile === 'ok'
      ? `${R_OK} Terbaca`
      : r.via === 'caption'
        ? `${R_WARN} Tidak terbaca, pakai deskripsi video`
        : `${R_NO} Tidak terbaca`
  const bioLine =
    s.bioLink === 'opened' ? 'tautan bio terbuka' : s.bioLink === 'failed' ? 'tautan bio gagal dibuka' : r.profile === 'ok' ? 'tanpa tautan bio' : ''
  out.push(`👤 <b>Profil</b>  ${profileLine}`)
  if (bioLine) out.push(`    ╰ 🔗 ${bioLine}`)

  // 02 · Saluran WhatsApp
  if (r.channelUrl) {
    const name = r.channelName ? cut(escapeHtml(r.channelName), 36) : 'Saluran WhatsApp'
    const fol = followersOf(r.channelDescription)
    out.push(`📢 <b>Saluran</b>  ${R_OK} ${name}`)
    if (fol) out.push(`    ╰ 👥 ${escapeHtml(fol)} pengikut`)
  } else {
    out.push(`📢 <b>Saluran</b>  ${r.profile === 'ok' || r.via === 'caption' ? R_NO + ' Tidak ditemukan' : R_SKIP + ' Dilewati'}`)
  }

  // 03 · Pencocokan video
  if (!r.video) {
    out.push(`🎯 <b>Video</b>  ${R_SKIP} Dilewati`)
  } else if (s.posts === 'inaccessible') {
    out.push(`🎯 <b>Video</b>  ${R_NO} Postingan belum tersedia`)
  } else if (s.posts === 'read' && r.match) {
    const m = r.match
    const label =
      m.level === 'exact'
        ? `${R_OK} Cocok pasti`
        : m.level === 'confident'
          ? `${R_OK} Cocok · ${Math.round(m.score * 100)}%`
          : `${R_WARN} Mungkin cocok · ${Math.round(m.score * 100)}%`
    out.push(`🎯 <b>Video</b>  ${label}`)
    const bits: string[] = []
    const d = dateOf(m.postedAt)
    if (d) bits.push(`📅 ${d}`)
    if (r.postsSource) bits.push(r.postsSource.kind === 'whatsapp' ? '📢 WhatsApp' : r.postsSource.kind === 'youtube' ? '▶️ YouTube' : '✈️ Telegram')
    if (bits.length > 0) out.push(`    ╰ ${bits.join('  ·  ')}`)
    if (m.ambiguous) out.push(`    ╰ ${R_WARN} Ada postingan lain yang mirip`)
  } else if (s.posts === 'read') {
    out.push(`🎯 <b>Video</b>  ${R_NO} Tidak ada yang cocok`)
    if (r.postsSource) out.push(`    ╰ 📄 ${r.postsSource.count} postingan dicek`)
  } else {
    out.push(`🎯 <b>Video</b>  ${R_SKIP} Dilewati`)
  }

  // 04 · Preset
  const alive = r.presets.filter((p) => p.state === 'alive')
  const unknown = r.presets.filter((p) => p.state === 'unknown')
  if (r.presets.length > 0) {
    out.push(`🎞 <b>Preset</b>  ${alive.length > 0 ? R_OK : R_WARN} ${r.presets.length} link ditemukan`)
    r.presets.slice(0, 4).forEach((p, i) => {
      const mark = p.state === 'alive' ? '🟢' : '🟡'
      const note = p.origin === 'creator' ? ' <i>(dari halaman kreator)</i>' : ''
      out.push(`    ╰ ${mark} <a href="${escapeHtml(p.url)}">Preset ${i + 1}</a>${note}`)
    })
    if (unknown.length > 0) out.push('    ╰ 🟡 = belum bisa dipastikan aktif')
  } else if (s.preset === 'skipped') {
    out.push(`🎞 <b>Preset</b>  ${R_SKIP} Dilewati`)
  } else {
    out.push(`🎞 <b>Preset</b>  ${R_NO} Tidak ada link langsung`)
  }
  if (r.deadPresets > 0) out.push(`    ╰ 🗑 ${r.deadPresets} link mati disembunyikan`)
  if (r.unmatchedPresets.length > 0) out.push(`    ╰ ${R_WARN} ${r.unmatchedPresets.length} link di halaman kreator belum tentu untuk video ini`)

  // Catatan akhir
  out.push('')
  out.push(LINE)
  if (r.failure) out.push(`💡 ${describeFailure(r.failure, handleName)}`)
  else if (alive.length > 0) out.push('✨ Preset siap dipakai.')
  out.push('<i>Hasil bergantung pada bio TikTok dan postingan publik kreator.</i>')

  return out.join('\n')
}

// Label tombol yang seragam dan singkat (opsional dipakai di pembuat keyboard).
export const TRACE_BUTTONS = {
  video: '▶️ Video',
  profile: '👤 Profil',
  channel: '📢 Saluran',
  post: '📌 Postingan',
  bio: '🔗 Link Bio',
  rescan: '🧭 Telusuri Profil',
  info: 'ℹ️ Alur',
} as const

// ---------- host yang dikenal ----------

const isTikTok = (h: string) => h === 'tiktok.com' || h.endsWith('.tiktok.com')
const isWhatsApp = (h: string) => h === 'whatsapp.com' || h === 'www.whatsapp.com'
const isTikWM = (h: string) => h === 'tikwm.com' || h === 'www.tikwm.com'
const isReader = (h: string) => h === 'r.jina.ai'
const isTelegram = (h: string) => h === 't.me'

// Halaman link-in-bio yang umum dipakai kreator. Hanya ini yang boleh dibuka dari tautan bio.
const HUB_HOSTS = [
  'linktr.ee', 'lynk.id', 'bio.link', 'beacons.ai', 'taplink.cc', 'campsite.bio',
  'solo.to', 'linkin.bio', 'carrd.co', 'linkbio.co', 'lnk.bio', 'bio.site', 'withkoji.com',
  'linkfly.to', 'direct.me', 'milkshake.app', 'stan.store', 'heylink.me', 'link.space',
]
// Pemendek link: hanya diikuti redirect-nya (isinya tidak dibaca) untuk mengetahui tujuan akhirnya.
const SHORT_HOSTS = [
  'bit.ly', 's.id', 'tinyurl.com', 't.ly', 'cutt.ly', 'rb.gy', 'shorturl.at', 'is.gd',
  'ow.ly', 'linktw.in', 'lnkd.in', 'wa.link',
]
const inList = (list: string[]) => (h: string) => list.some((d) => h === d || h.endsWith('.' + d))
const isHub = inList(HUB_HOSTS)
const isShort = inList(SHORT_HOSTS)

const hostOf = (url: string): string => {
  try {
    return new URL(url).hostname.toLowerCase()
  } catch {
    return ''
  }
}

// ---------- pengambilan halaman (aman: hanya host yang diizinkan, https saja) ----------

const MAX_BYTES = 1_500_000

type Page = { text: string | null; status: number; note: string }

async function fetchPage(
  url: string,
  allow: (host: string) => boolean,
  o: { ms?: number; hops?: number; accept?: string } = {}
): Promise<Page> {
  const ms = o.ms ?? 5500
  let hops = o.hops ?? 2
  let current = url
  for (;;) {
    let u: URL
    try {
      u = new URL(current)
    } catch {
      return { text: null, status: 0, note: 'URL tidak valid' }
    }
    const host = u.hostname.toLowerCase()
    if (u.protocol !== 'https:' || !isPublicHost(host) || !allow(host)) {
      return { text: null, status: 0, note: `host tidak diizinkan (${host})` }
    }
    try {
      const res = await fetch(u.toString(), {
        headers: {
          'User-Agent': UA,
          'Accept-Language': 'id-ID,id;q=0.9,en;q=0.7',
          Accept: o.accept ?? 'text/html,*/*',
        },
        redirect: 'manual', // redirect diikuti manual, dan hanya ke host yang diizinkan
        signal: AbortSignal.timeout(ms),
        cache: 'no-store',
      })
      if (res.status >= 300 && res.status < 400) {
        res.body?.cancel().catch(() => undefined)
        const loc = res.headers.get('location')
        if (!loc || hops <= 0) return { text: null, status: res.status, note: `redirect HTTP ${res.status} tidak bisa diikuti` }
        hops--
        current = new URL(loc, u).toString()
        continue
      }
      if (!res.ok) {
        res.body?.cancel().catch(() => undefined)
        return { text: null, status: res.status, note: `HTTP ${res.status}` }
      }
      // Hanya halaman teks (HTML / JSON); file biner (gambar, apk, zip, dll) tidak dibaca.
      const ct = res.headers.get('content-type') || ''
      if (ct && !/text\/|json|xml|html/i.test(ct)) {
        res.body?.cancel().catch(() => undefined)
        return { text: null, status: res.status, note: `bukan halaman teks (${ct.split(';')[0]})` }
      }
      return { text: (await res.text()).slice(0, MAX_BYTES), status: res.status, note: 'ok' }
    } catch (e) {
      const timeout = e instanceof Error && (e.name === 'TimeoutError' || e.name === 'AbortError')
      return { text: null, status: 0, note: timeout ? 'timeout' : 'koneksi gagal' }
    }
  }
}

// Ikuti redirect link pendek (tanpa membaca isinya) dan kembalikan tujuan akhirnya.
async function resolveRedirects(url: string, max = 4): Promise<string | null> {
  let current = url
  for (let i = 0; i <= max; i++) {
    let u: URL
    try {
      u = new URL(current)
    } catch {
      return null
    }
    if (u.protocol !== 'https:' || !isPublicHost(u.hostname.toLowerCase())) return null
    try {
      const res = await fetch(u.toString(), {
        headers: { 'User-Agent': UA },
        redirect: 'manual',
        signal: AbortSignal.timeout(5000),
        cache: 'no-store',
      })
      res.body?.cancel().catch(() => undefined)
      const loc = res.headers.get('location')
      if (res.status >= 300 && res.status < 400 && loc) {
        current = new URL(loc, u).toString()
        continue
      }
      return u.toString()
    } catch {
      return null
    }
  }
  return current
}

// ---------- pengurai (diekspor supaya mudah dites) ----------

export function isValidHandle(name: string): boolean {
  return /^[A-Za-z0-9._]{2,24}$/.test(name)
}

// Nama pengguna dari "@nama", "nama", atau link profil TikTok.
export function parseProfileInput(input: string): string | null {
  const s = input.trim()
  const fromUrl = profileFromUrl(s)
  if (fromUrl) return fromUrl
  const bare = s.replace(/^@+/, '')
  return isValidHandle(bare) ? bare : null
}

// Hanya link PROFIL (tiktok.com/@nama), bukan link video (…/video/123).
export function profileFromUrl(text: string): string | null {
  const m = text.match(/https?:\/\/(?:www\.|m\.)?tiktok\.com\/@([A-Za-z0-9._]{2,24})\/?(?:[?#]\S*)?(?=\s|$)/i)
  return m ? m[1] : null
}

export function decodeEntities(s: string): string {
  return s
    .replace(/\\u002F/gi, '/')
    .replace(/\\u0026/gi, '&')
    .replace(/\\\//g, '/')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#x2F;/gi, '/')
    .replace(/&#39;|&#x27;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (m, h) => safeCodePoint(parseInt(h, 16), m))
    .replace(/&#(\d+);/g, (m, n) => safeCodePoint(Number(n), m))
}

// Titik kode tidak valid (di luar rentang Unicode) dibiarkan apa adanya, supaya tidak melempar error.
function safeCodePoint(n: number, fallback: string): string {
  return Number.isInteger(n) && n >= 0 && n <= 0x10ffff ? String.fromCodePoint(n) : fallback
}

// Tautan bio TikTok sering TANPA skema ("linktr.ee/nama"). Jadikan https:// supaya bisa diproses.
export function normalizeLink(raw?: string | null): string | undefined {
  if (!raw) return undefined
  let s = decodeEntities(String(raw)).trim()
  if (!s) return undefined
  s = s.replace(/^http:\/\//i, 'https://')
  if (!/^https:\/\//i.test(s)) s = `https://${s.replace(/^\/+/, '')}`
  try {
    const u = new URL(s)
    return u.hostname.includes('.') ? u.toString() : undefined
  } catch {
    return undefined
  }
}

const looksBlocked = (html: string) => /captcha|verify to continue|access denied|are you a robot/i.test(html.slice(0, 20000))

export function parseTikTokProfile(html: string): { ok: boolean; bioLink?: string; signature?: string } {
  const m = html.match(/<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__"[^>]*>([\s\S]*?)<\/script>/)
  if (m) {
    try {
      const j = JSON.parse(m[1])
      const u = j?.__DEFAULT_SCOPE__?.['webapp.user-detail']?.userInfo?.user
      if (u) return { ok: true, bioLink: u.bioLink?.link || undefined, signature: u.signature || undefined }
    } catch {
      /* lanjut ke cara cadangan */
    }
  }
  const b = html.match(/"bioLink":\{"link":"([^"]+)"/)
  const sg = html.match(/"signature":"((?:[^"\\]|\\.)*)"/)
  if (!b && !sg) return { ok: false }
  let signature: string | undefined
  try {
    signature = sg ? JSON.parse(`"${sg[1]}"`) : undefined
  } catch {
    signature = sg?.[1]
  }
  return { ok: true, bioLink: b ? decodeEntities(b[1]) : undefined, signature }
}

// Balasan JSON TikWM (/api/user/info). Dibuat longgar karena bentuknya bisa berubah.
export function parseTikWM(raw: string): { ok: boolean; bioLink?: string; signature?: string } {
  try {
    const j = JSON.parse(raw)
    const u = j?.data?.user ?? j?.data?.userInfo?.user ?? j?.user
    if (!u || typeof u !== 'object') return { ok: false }
    const bl = u.bioLink ?? u.bio_link ?? u.bioUrl
    const link = typeof bl === 'string' ? bl : bl?.link
    const sig = u.signature ?? u.bio
    return {
      ok: true,
      bioLink: typeof link === 'string' && link ? link : undefined,
      signature: typeof sig === 'string' && sig ? sig : undefined,
    }
  } catch {
    return { ok: false }
  }
}

// Teks hasil pembaca halaman (r.jina.ai): dianggap profil kalau ada tanda statistik profil.
export function parseReaderText(text: string): { ok: boolean; signature?: string } {
  if (text.length < 200 || looksBlocked(text)) return { ok: false }
  if (!/follow(ers|ing)|pengikut|mengikuti/i.test(text)) return { ok: false }
  return { ok: true, signature: text.slice(0, 30_000) }
}

// Cari tautan Saluran WhatsApp di teks mana pun; hasilnya dinormalkan.
const CHANNEL_RE = /(?:https?:\/\/)?(?:www\.)?(?:whatsapp\.com|wa\.me)\/channel\/([A-Za-z0-9_-]{10,60})/i

export function findChannel(text: string): string | undefined {
  const t = decodeEntities(text)
  // Juga bentuk ter-encode di dalam parameter URL: whatsapp.com%2Fchannel%2FXXXX
  const m = t.match(CHANNEL_RE) ?? t.replace(/%2F/gi, '/').replace(/%3A/gi, ':').match(CHANNEL_RE)
  return m ? `https://www.whatsapp.com/channel/${m[1]}` : undefined
}

const SKIP_HOSTS = [
  'whatsapp.com', 'whatsapp.net', 'facebook.com', 'fbcdn.net', 'meta.com',
  'w3.org', 'schema.org', 'googleapis.com', 'gstatic.com', 'google-analytics.com',
  'googletagmanager.com', 'cloudfront.net', 'gravatar.com', 'sentry.io', 'jina.ai',
]
const TIKTOK_SKIP = ['tiktok.com', 'tiktokcdn.com', 'tiktokv.com', 'ttwstatic.com', 'byteoversea.com', 'ibytedtos.com']
const ASSET = /\.(png|jpe?g|gif|webp|svg|ico|css|js|mjs|woff2?|ttf|otf|map|mp4|webm)(\?|#|$)/i

// Link kosong-makna (aset, pelacak, atau milik platform itu sendiri).
function isNoise(url: string): boolean {
  const h = hostOf(url)
  if (!h) return true
  if (ASSET.test(url)) return true
  return [...SKIP_HOSTS, ...TIKTOK_SKIP].some((d) => h === d || h.endsWith('.' + d))
}

// Link tanpa skema yang umum di bio ("linktr.ee/nama", "s.id/xyz", "whatsapp.com/channel/…").
const BARE = new RegExp(
  `(?<![\\w/@.-])((?:${[...HUB_HOSTS, ...SHORT_HOSTS, 'whatsapp\\.com/channel', 'wa\\.me/channel']
    .map((d) => d.replace(/\./g, '\\.'))
    .join('|')})(?:/[^\\s"'<>\\\\)\\]]*)?)`,
  'gi'
)

// Kumpulkan semua link http(s) dari teks (tanpa boilerplate), unik, maksimal 60.
export function collectLinks(raw: string): string[] {
  const text = decodeEntities(raw)
  const found = text.match(/https?:\/\/[^\s"'<>\\)\]]+/gi) || []
  const bare = [...text.matchAll(BARE)].map((m) => `https://${m[1]}`)
  const out = new Set<string>()
  for (const f of [...found, ...bare]) {
    const url = f.replace(/[.,;!?]+$/, '')
    try {
      const h = new URL(url).hostname.toLowerCase()
      if (SKIP_HOSTS.some((d) => h === d || h.endsWith('.' + d))) continue
      out.add(url)
    } catch {
      /* abaikan link rusak */
    }
    if (out.size >= 60) break
  }
  return [...out]
}

// Semua tautan <a href> (termasuk yang relatif) dan meta-refresh di sebuah halaman.
export function pageLinks(html: string, base: string): string[] {
  const out: string[] = []
  const push = (raw: string) => {
    try {
      const u = new URL(decodeEntities(raw).trim(), base)
      if (u.protocol === 'https:' || u.protocol === 'http:') out.push(u.toString())
    } catch {
      /* abaikan */
    }
  }
  for (const m of html.matchAll(/<a\b[^>]*?\bhref\s*=\s*["']([^"'#][^"']*)["']/gi)) push(m[1])
  for (const m of html.matchAll(/<meta[^>]+http-equiv=["']refresh["'][^>]+content=["'][^"']*url=([^"']+)["']/gi)) push(m[1])
  return out
}

// Situs besar yang tidak berguna dibuka dari server (butuh login / JavaScript berat).
const NO_CRAWL = [
  ...TIKTOK_SKIP, 'instagram.com', 'facebook.com', 'fb.com', 'fb.me', 'youtube.com', 'youtu.be',
  'twitter.com', 'x.com', 'spotify.com', 'pinterest.com', 'play.google.com', 'apps.apple.com',
  'shopee.co.id', 'tokopedia.com', 'whatsapp.com', 'wa.me',
]
const isNoCrawl = (h: string) => NO_CRAWL.some((d) => h === d || h.endsWith('.' + d))

// Nama Channel Telegram publik dari link t.me/nama (bukan link undangan / bot / berbagi).
export function telegramChannelName(url: string): string | null {
  try {
    const u = new URL(url)
    if (u.hostname.toLowerCase() !== 't.me') return null
    const name = u.pathname.split('/').filter(Boolean)[0]
    if (!name || !/^[A-Za-z][A-Za-z0-9_]{3,31}$/.test(name)) return null
    if (/^(s|joinchat|share|addstickers|proxy|socks|iv|c|login)$/i.test(name) || /bot$/i.test(name)) return null
    return name
  } catch {
    return null
  }
}

function metaContent(html: string, prop: string): string | undefined {
  const a = html.match(new RegExp(`<meta[^>]+property=["']${prop}["'][^>]+content=["']([^"']*)["']`, 'i'))
  const b = html.match(new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]+property=["']${prop}["']`, 'i'))
  const v = a?.[1] ?? b?.[1]
  return v ? decodeEntities(v).trim() : undefined
}

// ---------- membaca profil (beberapa cara, berurutan) ----------

type Profile = { via: 'tiktok' | 'tikwm' | 'reader'; bioLink?: string; signature?: string }

async function readProfile(name: string, diag: string[], deadline: number): Promise<Profile | null> {
  // (a) Halaman profil TikTok langsung
  const a = await fetchPage(`https://www.tiktok.com/@${name}`, isTikTok)
  if (a.text) {
    const p = parseTikTokProfile(a.text)
    if (p.ok) {
      diag.push('Profil TikTok langsung: OK')
      return { via: 'tiktok', bioLink: p.bioLink, signature: p.signature }
    }
    diag.push(
      `Profil TikTok langsung: HTTP ${a.status} tapi data profil tidak ada` +
        (looksBlocked(a.text) ? ' (halaman verifikasi/captcha, server diblokir)' : ' (akun tidak ada / privat / halaman berubah)')
    )
  } else {
    diag.push(`Profil TikTok langsung: gagal (${a.note})`)
  }

  // (b) Layanan TikWM
  if (Date.now() > deadline) {
    diag.push('Waktu penelusuran habis')
    return null
  }
  const b = await fetchPage(`https://www.tikwm.com/api/user/info?unique_id=${encodeURIComponent(name)}`, isTikWM, {
    accept: 'application/json',
  })
  if (b.text) {
    const p = parseTikWM(b.text)
    if (p.ok) {
      diag.push('TikWM: OK')
      return { via: 'tikwm', bioLink: p.bioLink, signature: p.signature }
    }
    diag.push('TikWM: balasan diterima tapi tidak ada data profil')
  } else {
    diag.push(`TikWM: gagal (${b.note})`)
  }

  // (c) Pembaca halaman r.jina.ai
  if (Date.now() > deadline - 4000) {
    diag.push('Waktu penelusuran habis')
    return null
  }
  const c = await fetchPage(`https://r.jina.ai/https://www.tiktok.com/@${name}`, isReader, { ms: 9000, accept: 'text/plain' })
  if (c.text) {
    const p = parseReaderText(c.text)
    if (p.ok) {
      diag.push('Pembaca halaman: OK')
      return { via: 'reader', signature: p.signature }
    }
    diag.push('Pembaca halaman: isi diterima tapi bukan halaman profil')
  } else {
    diag.push(`Pembaca halaman: gagal (${c.note})`)
  }

  return null
}

// ---------- cache (memori instance; dipakai ulang selama instance serverless masih hangat) ----------

class TtlCache<T> {
  private m = new Map<string, { v: T; exp: number }>()
  constructor(private max = 300) {}
  get(k: string): T | undefined {
    const e = this.m.get(k)
    if (!e) return undefined
    if (e.exp < Date.now()) {
      this.m.delete(k)
      return undefined
    }
    return e.v
  }
  set(k: string, v: T, ttlMs: number) {
    if (this.m.size >= this.max) {
      const first = this.m.keys().next().value
      if (first !== undefined) this.m.delete(first)
    }
    this.m.set(k, { v, exp: Date.now() + ttlMs })
  }
}

const MIN = 60_000
const HOUR = 60 * MIN

type CreatorSource = {
  profile: 'ok' | 'unreadable'
  via?: TraceResult['via']
  bio?: string
  bioLink?: string
  hadSeeds: boolean // ada tautan yang diselidiki (bio / teks bio)
  bioLinkState: 'opened' | 'failed' | 'none'
  channelUrl?: string
  channelName?: string
  channelDesc?: string
  telegram: string[] // Channel Telegram publik milik kreator (sumber postingan yang bisa dibaca)
  links: string[]
  extra: string[]
  checked: { url: string; ok: boolean }[]
  diag: string[]
}

const creatorCache = new TtlCache<CreatorSource>()
const postsCache = new TtlCache<ChannelPost[]>()
const resultCache = new TtlCache<TraceResult>()

// ---------- ID video dari link pendek TikTok (vt.tiktok.com/XXXX) ----------
// Postingan kreator hampir selalu memuat link pendek, yang tidak memuat ID video. Redirect-nya diikuti
// (hanya header Location, isinya tidak dibaca) untuk mendapat ID aslinya, supaya bisa dicocokkan PASTI dengan video yang dicari.

const TT_SHORT = /https?:\/\/(?:vt|vm)\.tiktok\.com\/[A-Za-z0-9_-]+\/?|https?:\/\/(?:www\.)?tiktok\.com\/t\/[A-Za-z0-9_-]+\/?/gi
const ttIdCache = new TtlCache<string | null>(2000)

async function tiktokIdFromShort(url: string): Promise<string | null> {
  const key = canonicalUrl(url)
  const hit = ttIdCache.get(key)
  if (hit !== undefined) return hit
  let current = url
  let id: string | null = null
  let conclusive = false
  for (let hop = 0; hop < 4; hop++) {
    let u: URL
    try {
      u = new URL(current)
    } catch {
      conclusive = true
      break
    }
    const h = u.hostname.toLowerCase()
    if (u.protocol !== 'https:' || !isTikTok(h)) {
      conclusive = true
      break
    }
    const direct = videoIdFromUrl(u.toString())
    if (direct) {
      id = direct
      conclusive = true
      break
    }
    try {
      const res = await fetch(u.toString(), {
        headers: { 'User-Agent': UA },
        redirect: 'manual',
        signal: AbortSignal.timeout(4000),
        cache: 'no-store',
      })
      res.body?.cancel().catch(() => undefined)
      const loc = res.headers.get('location')
      if (res.status >= 300 && res.status < 400 && loc) {
        current = new URL(loc, u).toString()
        continue
      }
      conclusive = true
      break
    } catch {
      break // gangguan sementara: jangan di-cache
    }
  }
  if (id || conclusive) ttIdCache.set(key, id, id ? 7 * 24 * HOUR : 30 * MIN)
  return id
}

// Tambahkan link video lengkap (berisi ID) ke postingan yang memuat link pendek TikTok.
async function enrichPosts(posts: ChannelPost[], budgetMs: number, diag: string[]): Promise<ChannelPost[]> {
  const shortsOf = (p: ChannelPost) => [...new Set([...(p.text.match(TT_SHORT) ?? []), ...p.links.filter((l) => new RegExp(TT_SHORT.source, 'i').test(l))])]
  const recent = [...posts].sort((a, b) => (b.postedAt ?? 0) - (a.postedAt ?? 0)).slice(0, 40)
  const urls = [...new Set(recent.flatMap(shortsOf))].slice(0, 30)
  if (urls.length === 0) return posts
  const resolved = new Map<string, string | null>()
  await withTimeout<unknown>(
    Promise.all(urls.map(async (u) => resolved.set(u, await tiktokIdFromShort(u).catch(() => null)))),
    Math.max(1500, budgetMs),
    undefined
  )
  const got = [...resolved.values()].filter(Boolean).length
  diag.push(`Link pendek TikTok di postingan: ${urls.length} · ID terbaca: ${got}`)
  if (got === 0) return posts
  return posts.map((p) => {
    const extra = shortsOf(p)
      .map((u) => resolved.get(u))
      .filter((id): id is string => !!id)
      .map((id) => `https://www.tiktok.com/video/${id}`)
    return extra.length > 0 ? { ...p, links: [...new Set([...p.links, ...extra])] } : p
  })
}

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

// ---------- postingan Channel Telegram publik (pratinjau web t.me/s/...) ----------

function htmlToText(html: string): string {
  return decodeEntities(
    html
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/p>/gi, '\n')
      .replace(/<[^>]+>/g, '')
  )
    .replace(/[ \t]+\n/g, '\n')
    .trim()
}

export function parseTelegramPosts(html: string, channel: string): ChannelPost[] {
  const out: ChannelPost[] = []
  const chunks = html.split(/<div class="tgme_widget_message_wrap/).slice(1)
  for (const chunk of chunks) {
    const idm = chunk.match(/data-post="([^"]+)"/)
    if (!idm) continue
    const tm = chunk.match(/<div class="tgme_widget_message_text js-message_text"[^>]*>([\s\S]*?)<\/div>/)
    const textHtml = tm?.[1] ?? ''
    const text = htmlToText(textHtml).slice(0, 3000)
    const links = [...new Set([...pageLinks(textHtml, 'https://t.me/'), ...collectLinks(text)])].filter(
      (l) => !/^https:\/\/t\.me\/s\//.test(l)
    )
    const th = chunk.match(/tgme_widget_message_(?:video_thumb|photo_wrap)[^>]*style="[^"]*background-image:url\('([^']+)'\)/)
    const when = chunk.match(/<time[^>]*datetime="([^"]+)"/)
    const href = chunk.match(/<a class="tgme_widget_message_date" href="([^"]+)"/)
    const postedAt = when ? Date.parse(when[1]) : NaN
    if (!text && !th) continue
    out.push({
      id: idm[1],
      source: 'telegram',
      url: href ? decodeEntities(href[1]) : `https://t.me/${idm[1]}`,
      text,
      links,
      thumbUrl: th ? decodeEntities(th[1]) : undefined,
      postedAt: Number.isFinite(postedAt) ? postedAt : undefined,
      hasVideo: /tgme_widget_message_video/.test(chunk),
    })
  }
  void channel
  return out
}

const msgNumber = (p: ChannelPost) => Number(p.id.split('/').pop())

// Baca postingan channel Telegram publik. Halaman yang lebih lama hanya dibuka kalau perlu
// (postingan paling lama di halaman masih lebih baru dari video yang dicari).
async function readTelegramPosts(
  name: string,
  video: VideoInfo | undefined,
  deadline: number,
  diag: string[],
  maxPages = 3
): Promise<ChannelPost[]> {
  const key = `${name.toLowerCase()}:${maxPages}`
  const hit = postsCache.get(key)
  if (hit) {
    diag.push(`Postingan Telegram @${name}: dari cache (${hit.length})`)
    return hit
  }
  const all: ChannelPost[] = []
  let before: number | undefined
  for (let page = 0; page < maxPages; page++) {
    if (Date.now() > deadline - 4500) {
      diag.push('Waktu habis saat membaca postingan')
      break
    }
    const url = `https://t.me/s/${name}${before ? `?before=${before}` : ''}`
    const pg = await fetchPage(url, isTelegram, { ms: 4000 })
    if (!pg.text) {
      diag.push(`Postingan Telegram @${name} (hal. ${page + 1}): gagal (${pg.note})`)
      break
    }
    const posts = parseTelegramPosts(pg.text, name)
    if (posts.length === 0) {
      diag.push(`Postingan Telegram @${name} (hal. ${page + 1}): tidak ada postingan publik`)
      break
    }
    for (const p of posts) if (!all.some((x) => x.id === p.id)) all.push(p)
    const oldestAt = Math.min(...posts.map((p) => p.postedAt ?? Infinity))
    if (video?.createdAt && Number.isFinite(oldestAt) && oldestAt < video.createdAt - 86_400_000) break
    const oldestId = Math.min(...posts.map(msgNumber).filter(Number.isFinite))
    if (!Number.isFinite(oldestId) || oldestId <= 1) break
    before = oldestId
  }
  diag.push(`Postingan Telegram @${name}: ${all.length} dibaca`)
  if (all.length > 0) postsCache.set(key, all, 30 * MIN)
  return all
}

// ---------- langkah 01 + 02: profil & saluran (di-cache per kreator) ----------

type Prof = { via: NonNullable<TraceResult['via']>; bioLink?: string; signature?: string }

async function resolveCreator(
  name: string,
  progress: TraceProgress,
  t0: number,
  video: VideoInfo | undefined
): Promise<CreatorSource> {
  const ckey = name.toLowerCase()
  const cached = creatorCache.get(ckey)
  if (cached) {
    await progress(1, cached.profile === 'ok' ? 'done' : 'fail')
    await progress(2, cached.profile !== 'ok' ? 'skip' : cached.channelUrl ? 'done' : 'fail')
    return { ...cached, diag: [...cached.diag, '(profil & saluran dari cache)'] }
  }

  const diag: string[] = []
  const links: string[] = []
  const extra: string[] = []
  const add = (more: string[]) => more.forEach((l) => !links.includes(l) && links.push(l))
  const addExtra = (more: string[], skip?: string) =>
    more.forEach((l) => {
      if (l === skip || isNoise(l) || isHub(hostOf(l)) || extra.includes(l) || extra.length >= 8) return
      extra.push(l)
    })

  // 01 · Profil TikTok
  await progress(1, 'run')
  let prof: Prof | null = isValidHandle(name) ? await readProfile(name, diag, t0 + 18_000) : null
  if (!isValidHandle(name)) diag.push('Nama pengguna tidak valid')
  let profileOk = !!prof
  if (!prof) {
    await progress(1, 'fail')
    // Profil tidak terbaca: jangan berhenti kalau deskripsi video sendiri memuat tautan yang bisa ditelusuri.
    const cap = video?.caption ?? ''
    if (cap && (collectLinks(cap).length > 0 || findChannel(cap))) {
      diag.push('Profil tidak terbaca; memakai tautan dari deskripsi video')
      prof = { via: 'caption', signature: cap }
    } else {
      const src: CreatorSource = {
        profile: 'unreadable', hadSeeds: false, bioLinkState: 'none', telegram: [], links, extra, checked: [], diag,
      }
      creatorCache.set(ckey, src, 10 * MIN)
      await progress(2, 'skip')
      return src
    }
  } else {
    await progress(1, 'done')
  }

  // 02 · Saluran WhatsApp
  await progress(2, 'run')
  const bioLink = normalizeLink(prof.bioLink)
  const bio = prof.signature
  diag.push(`Bio: ${bio ? 'ada' : 'kosong'} · Tautan bio: ${bioLink ?? 'tidak ada'}`)

  // Daftar tautan yang diselidiki: tautan bio dulu, lalu tautan di teks bio.
  const fromText = collectLinks(bio ?? '')
  const seeds: string[] = []
  if (bioLink) seeds.push(bioLink)
  for (const l of fromText) {
    if (seeds.includes(l)) continue
    // Dari teks hasil pembaca halaman (banyak isi lain), hanya tautan yang relevan.
    if (prof.via === 'reader' && !(isHub(hostOf(l)) || isShort(hostOf(l)) || findChannel(l) || telegramChannelName(l))) continue
    seeds.push(l)
  }
  add(seeds)
  if (prof.via !== 'reader') addExtra(fromText, bioLink)

  let channelUrl = findChannel(`${bioLink ?? ''} ${bio ?? ''}`)
  const hasTelegram = () => links.some((l) => !!telegramChannelName(l))

  // Buka tautan di profil (apa pun hostnya, hanya https & situs publik), cari tautan Saluran WhatsApp
  // dan Channel Telegram, lalu kumpulkan semua link di dalamnya. Dari tiap halaman, tautan yang tampak
  // relevan (link pendek, link-in-bio, atau yang bertuliskan saluran / WhatsApp / preset) dibuka satu tingkat lagi.
  // Halaman channel Telegram tidak dibuka di sini (dibaca terpisah di langkah 03).
  const crawlDeadline = t0 + 25_000
  const checked: { url: string; ok: boolean }[] = []
  const seen = new Set<string>()
  const queue: { url: string; depth: number }[] = seeds.map((url) => ({ url, depth: 0 }))
  let opened = 0
  while (queue.length > 0 && !(channelUrl && hasTelegram()) && opened < 6) {
    if (Date.now() > crawlDeadline) {
      diag.push('Waktu penelusuran habis sebelum semua tautan diperiksa')
      break
    }
    const item = queue.shift()!
    let url = item.url
    let host = hostOf(url)
    if (!host || seen.has(url)) continue
    seen.add(url)
    if (telegramChannelName(url)) {
      addExtra([url], bioLink)
      continue
    }
    if (isNoCrawl(host)) {
      addExtra([url], bioLink)
      continue
    }

    // Link pendek: ikuti redirect-nya untuk tahu tujuan akhir.
    if (isShort(host)) {
      const fin = await resolveRedirects(url)
      diag.push(`Link pendek ${host}: ${fin ? `menuju ${hostOf(fin)}` : 'redirect gagal diikuti'}`)
      if (!fin) {
        checked.push({ url, ok: false })
        continue
      }
      url = fin
      host = hostOf(fin)
      add([fin])
      const ch = findChannel(fin)
      if (ch) {
        channelUrl ??= ch
        continue
      }
      if (seen.has(url) || isNoCrawl(host) || telegramChannelName(url)) {
        addExtra([url], bioLink)
        continue
      }
      seen.add(url)
    }

    const pg = await fetchPage(url, () => true)
    opened++
    checked.push({ url, ok: !!pg.text })
    diag.push(`Buka ${host}: ${pg.text ? 'OK' : `gagal (${pg.note})`}`)
    addExtra([url], bioLink)
    if (!pg.text) continue

    const found = [...new Set([...collectLinks(pg.text), ...pageLinks(pg.text, url)])]
    add(found)
    addExtra(found, bioLink)
    const ch = findChannel(pg.text)
    if (ch) channelUrl ??= ch

    // Satu tingkat lagi: tautan yang tampak mengarah ke saluran / preset.
    if (item.depth < 1) {
      const rank = (l: string): number => {
        const h = hostOf(l)
        if (!h || h === host || seen.has(l) || isNoise(l) || isNoCrawl(h)) return 0
        if (isShort(h) || isHub(h)) return 2
        return /channel|saluran|whatsapp|(?:^|[\/._-])(?:wa|sl)(?:$|[\/._-])|preset|join/i.test(l) ? 1 : 0
      }
      found
        .map((l) => ({ l, r: rank(l) }))
        .filter((x) => x.r > 0)
        .sort((x, y) => y.r - x.r)
        .slice(0, 3)
        .forEach((x) => queue.push({ url: x.l, depth: item.depth + 1 }))
    }
  }

  const telegram = [...new Set(links.map((l) => telegramChannelName(l)).filter((n): n is string => !!n))].slice(0, 2)
  if (telegram.length > 0) diag.push(`Channel Telegram kreator: ${telegram.map((n) => '@' + n).join(', ')}`)

  let channelName: string | undefined
  let channelDesc: string | undefined
  if (channelUrl) {
    diag.push(`Saluran WhatsApp: ${channelUrl}`)
    const page = await fetchPage(channelUrl, isWhatsApp, { ms: 4000 })
    if (page.text) {
      channelName = metaContent(page.text, 'og:title')
      channelDesc = metaContent(page.text, 'og:description')
      diag.push(`Halaman saluran: OK · nama: ${channelName ?? '-'} · deskripsi: ${channelDesc ? 'ada' : 'kosong'}`)
      add(collectLinks(`${channelDesc ?? ''} ${page.text}`))
      addExtra(collectLinks(channelDesc ?? ''), bioLink)
    } else {
      diag.push(`Halaman saluran: gagal (${page.note})`)
    }
    await progress(2, 'done')
  } else {
    diag.push('Saluran WhatsApp: tidak ditemukan di bio / link-in-bio')
    await progress(2, 'fail')
  }

  const bioLinkState: CreatorSource['bioLinkState'] =
    seeds.length === 0 ? 'none' : checked.some((c) => c.ok) ? 'opened' : checked.length > 0 ? 'failed' : channelUrl ? 'opened' : 'none'

  const src: CreatorSource = {
    profile: profileOk ? 'ok' : 'unreadable',
    via: prof.via,
    bio,
    bioLink,
    hadSeeds: seeds.length > 0,
    bioLinkState,
    channelUrl,
    channelName,
    channelDesc,
    telegram,
    links,
    extra,
    checked,
    diag,
  }
  creatorCache.set(ckey, src, channelUrl || telegram.length > 0 ? 6 * HOUR : 30 * MIN)
  return src
}

// ---------- validasi & pemilihan hasil ----------

async function validatePresets(
  cands: { url: string; origin: PresetCandidate['origin'] }[],
  budgetMs: number
): Promise<PresetCandidate[]> {
  const seen = new Set<string>()
  const uniq = cands.filter((c) => {
    const k = canonicalUrl(c.url)
    if (seen.has(k)) return false
    seen.add(k)
    return true
  })
  return Promise.all(
    uniq.slice(0, 5).map(async (c): Promise<PresetCandidate> => {
      const r = await withTimeout<LinkCheck | null>(checkLink(c.url), budgetMs, null)
      const state = r?.state === 'alive' ? 'alive' : r?.state === 'dead' ? 'dead' : 'unknown'
      return { url: c.url, state, httpStatus: r?.status || undefined, origin: c.origin }
    })
  )
}

function pickFailure(r: TraceResult, src: CreatorSource): FailureCode | undefined {
  if (r.presets.some((p) => p.state === 'alive' || p.state === 'unknown')) return undefined
  const s = r.status
  if (s.profile === 'unreadable' && !src.channelUrl && src.telegram.length === 0) return 'profile-unreadable'
  if (!src.channelUrl && src.telegram.length === 0) {
    if (!src.hadSeeds) return 'bio-no-link'
    if (src.bioLinkState === 'failed') return 'bio-link-unreachable'
    return 'channel-not-found'
  }
  if (r.video) {
    if (s.posts !== 'read') return 'posts-inaccessible'
    if (s.match === 'no-match') return 'no-match'
    if (s.preset === 'dead') return 'preset-unreachable'
    return 'match-no-preset'
  }
  // Penelusuran manual (tanpa video): tidak ada pencocokan.
  if (s.preset === 'dead') return 'preset-unreachable'
  return 'posts-inaccessible'
}

async function replayProgress(r: TraceResult, progress: TraceProgress) {
  const s = r.status
  await progress(1, s.profile === 'ok' || r.via === 'caption' ? 'done' : 'fail')
  await progress(2, r.channelUrl ? 'done' : s.profile === 'unreadable' && !r.via ? 'skip' : 'fail')
  await progress(3, !r.video ? 'skip' : s.match === 'matched' || s.match === 'possible' ? 'done' : s.posts === 'read' || s.posts === 'inaccessible' ? 'fail' : 'skip')
  await progress(4, r.presets.length > 0 ? 'done' : s.preset === 'skipped' ? 'skip' : 'fail')
}

// ---------- alur utama ----------

export async function traceCreatorSource(
  handleName: string,
  progress: TraceProgress = () => undefined,
  video?: VideoInfo
): Promise<TraceResult> {
  const t0 = Date.now()
  // Link video yang dikirim pengguna juga sering berupa link pendek: ambil ID aslinya.
  if (video && !video.id) {
    const id = await withTimeout(tiktokIdFromShort(video.url).catch(() => null), 5000, null)
    if (id) video = { ...video, id }
  }
  // Batas total (webhook Vercel dibatasi 60 dtk, sebagian sudah terpakai untuk mencari video).
  const deadline = t0 + 30_000
  const vkey = video ? (video.id ?? canonicalUrl(video.url)) : 'manual'
  const rkey = `${handleName.toLowerCase()}:${vkey}`

  const hit = resultCache.get(rkey)
  if (hit) {
    await replayProgress(hit, progress)
    return { ...hit, diag: [...hit.diag, '(hasil penelusuran dari cache)'] }
  }

  const src = await resolveCreator(handleName, progress, t0, video)
  const diag = [...src.diag]

  const status: TraceStatus = {
    profile: src.profile,
    bio: src.profile === 'unreadable' ? 'unknown' : src.hadSeeds ? 'links' : 'no-links',
    bioLink: src.bioLinkState,
    channel: src.channelUrl ? 'found' : 'not-found',
    posts: 'skipped',
    match: 'skipped',
    preset: 'skipped',
  }
  const result: TraceResult = {
    profile: src.profile,
    via: src.via,
    bio: src.bio,
    bioLink: src.bioLink,
    channelUrl: src.channelUrl,
    channelName: src.channelName,
    channelDescription: src.channelDesc,
    links: src.links,
    extra: src.extra,
    checked: src.checked,
    diag,
    video,
    status,
    presets: [],
    deadPresets: 0,
    unmatchedPresets: [],
  }

  const hasSource = !!src.channelUrl || src.telegram.length > 0
  const finish = (ttl: number): TraceResult => {
    result.failure = pickFailure(result, src)
    resultCache.set(rkey, result, result.presets.length > 0 ? 30 * MIN : ttl)
    return result
  }

  // Tidak ada saluran maupun sumber postingan: tahap 03 & 04 tidak bisa dijalankan.
  if (!hasSource) {
    await progress(3, 'skip')
    await progress(4, 'skip')
    status.posts = 'none'
    // Tetap pakai link preset yang terbaca langsung dari link-in-bio (alur lama), tapi hanya sebagai
    // hasil "dari halaman kreator" kalau ada.
    return withCreatorLevel(result, video, diag, deadline, progress).then(() => finish(10 * MIN))
  }

  // 03 · Pencocokan video
  let matchedPost: ChannelPost | undefined
  let creatorPosts: ChannelPost[] = []
  let failTtl = 10 * MIN // lama hasil gagal di-cache; dipendekkan kalau saluran baru menunggu worker
  if (video) {
    await progress(3, 'run')
    const posts: ChannelPost[] = []
    // Sumber utama: postingan Saluran WhatsApp yang disimpan wa-worker di Supabase.
    if (src.channelUrl && Date.now() < deadline - 4500) {
      const wa = await readWhatsAppPosts(src.channelUrl, { limit: 60 })
      diag.push(`Postingan Saluran WhatsApp (Supabase): ${wa.note}`)
      if (wa.state === 'registered' || wa.state === 'pending') failTtl = MIN
      if (wa.posts.length > 0) {
        result.postsSource = { kind: 'whatsapp', url: src.channelUrl, count: wa.posts.length }
        posts.push(...wa.posts)
      }
    }
    // Cadangan: sumber publik lain milik kreator (Channel Telegram).
    if (posts.length === 0) {
      for (const tg of src.telegram) {
        if (Date.now() > deadline - 4500) break
        const got = await readTelegramPosts(tg, video, deadline, diag)
        if (got.length > 0 && !result.postsSource) result.postsSource = { kind: 'telegram', url: `https://t.me/s/${tg}`, count: got.length }
        posts.push(...got)
        if (posts.length > 0) break // satu sumber yang terbaca sudah cukup
      }
    }
    if (posts.length === 0) {
      status.posts = 'inaccessible'
      diag.push(
        src.channelUrl
          ? 'Postingan: belum ada postingan Saluran WhatsApp di Supabase dan tidak ada sumber publik lain yang terbaca'
          : 'Postingan: tidak ada sumber yang bisa dibaca'
      )
      await progress(3, 'fail')
    } else {
      status.posts = 'read'
      const enriched = await enrichPosts(posts, Math.min(6000, deadline - Date.now() - 4000), diag)
      const outcome: MatchOutcome = await matchPosts(video, enriched, { deadline: deadline - 500, trust: src.channelUrl ? 1 : 0.9 })
      diag.push(
        `Pencocokan: ${outcome.postsChecked} postingan · visual ${outcome.visualUsed ? 'dipakai' : 'tidak dipakai'} · hasil ${outcome.level}` +
          (outcome.best ? ` (${Math.round(outcome.best.score * 100)}%)` : '') +
          (outcome.ambiguous ? ' · ambigu' : '')
      )
      for (const m of outcome.ranked) {
        diag.push(`  ${Math.round(m.score * 100)}% ${m.level} · ${m.post.id} · ${m.signals.map((x) => x.name).join('+') || '-'}`)
      }
      if (outcome.best && outcome.level !== 'none') {
        const b = outcome.best
        matchedPost = b.post
        status.match = b.level === 'possible' ? 'possible' : 'matched'
        result.match = {
          level: b.level as 'exact' | 'confident' | 'possible',
          score: b.score,
          ambiguous: outcome.ambiguous,
          postUrl: b.post.url,
          postedAt: b.post.postedAt,
          postText: snippet(b.post.text, 140),
          source: b.post.source,
          signals: b.signals.map((x) => x.note),
        }
        await progress(3, 'done')
      } else {
        status.match = 'no-match'
        await progress(3, 'fail')
      }
    }
  } else {
    await progress(3, 'skip')
    // Penelusuran manual: tanpa video, postingan terbaru dibaca hanya untuk mencari link preset kreator.
    if (src.channelUrl && Date.now() < deadline - 4500) {
      const wa = await readWhatsAppPosts(src.channelUrl, { limit: 10 })
      diag.push(`Postingan Saluran WhatsApp (Supabase): ${wa.note}`)
      if (wa.state === 'registered' || wa.state === 'pending') failTtl = MIN
      if (wa.posts.length > 0) {
        result.postsSource = { kind: 'whatsapp', url: src.channelUrl, count: wa.posts.length }
        creatorPosts.push(...wa.posts)
      }
    }
    if (creatorPosts.length === 0) {
      for (const tg of src.telegram) {
        if (Date.now() > deadline - 4500) break
        creatorPosts.push(...(await readTelegramPosts(tg, undefined, deadline, diag, 1)))
        if (creatorPosts.length > 0) break
      }
    }
    status.posts = creatorPosts.length > 0 ? 'read' : src.channelUrl || src.telegram.length > 0 ? 'inaccessible' : 'none'
  }

  // 04 · Penemuan preset
  await progress(4, 'run')
  const cands: { url: string; origin: PresetCandidate['origin'] }[] = []
  if (matchedPost) {
    const found = extractPresetUrls(matchedPost)
    for (const u of found.preset) cands.push({ url: u, origin: 'post' })
    // Postingan sering hanya menautkan halaman perantara milik kreator (mis. halaman unduhan), bukan link Alight Motion langsung.
    const hops = found.other
      .filter((l) => {
        const h = hostOf(l)
        return !!h && !isNoise(l) && !isNoCrawl(h) && !/(^|\.)(drive|docs)\.google\.com$/.test(h) && !telegramChannelName(l)
      })
      .slice(0, 3)
    for (const l of hops) if (!result.extra.includes(l)) result.extra.unshift(l) // supaya tampil sebagai tombol
    if (cands.length === 0 && hops.length > 0 && Date.now() < deadline - 5000) {
      await Promise.all(
        hops.map(async (u) => {
          const pg = await fetchPage(u, () => true, { ms: 4500 })
          diag.push(`Halaman tautan di postingan ${hostOf(u)}: ${pg.text ? 'OK' : `gagal (${pg.note})`}`)
          if (!pg.text) return
          const links = [...new Set([...collectLinks(pg.text), ...pageLinks(pg.text, u)])]
          const pu = splitLinks(links.join('\n')).preset
          diag.push(`  link preset ditemukan di halaman itu: ${pu.length}`)
          for (const x of pu) cands.push({ url: x, origin: 'post' })
        })
      )
    }
  } else if (!video) {
    for (const p of creatorPosts.slice(0, 6)) for (const u of extractPresetUrls(p).preset) cands.push({ url: u, origin: 'creator' })
    for (const u of splitLinks(src.links.join('\n')).preset) cands.push({ url: u, origin: 'creator' })
  }
  if (video && !matchedPost) {
    // Link preset di halaman kreator yang tidak terbukti cocok dengan video: tidak jadi hasil utama.
    const shown = new Set<string>()
    for (const u of splitLinks(src.links.join('\n')).preset) {
      const k = canonicalUrl(u)
      if (!shown.has(k) && shown.size < 3) {
        shown.add(k)
        result.unmatchedPresets.push(u)
      }
    }
  }

  if (cands.length === 0) {
    status.preset = matchedPost ? 'none' : 'skipped'
    await progress(4, matchedPost ? 'fail' : 'skip')
    return finish(failTtl)
  }
  const budget = Math.max(1500, Math.min(3500, deadline - Date.now() - 300))
  const checked = await validatePresets(cands, budget)
  result.presets = checked.filter((p) => p.state !== 'dead')
  result.deadPresets = checked.length - result.presets.length
  for (const p of checked) diag.push(`Validasi preset ${p.state}${p.httpStatus ? ` (HTTP ${p.httpStatus})` : ''}: ${canonicalUrl(p.url)}`)
  status.preset = result.presets.some((p) => p.state === 'alive') ? 'found' : result.presets.length > 0 ? 'unverified' : 'dead'
  await progress(4, result.presets.length > 0 ? 'done' : 'fail')
  return finish(failTtl)
}

// Tanpa saluran / sumber postingan: hanya link preset yang terbaca di link-in-bio (penelusuran manual),
// atau daftar "belum terbukti cocok" (penelusuran dari video).
async function withCreatorLevel(
  result: TraceResult,
  video: VideoInfo | undefined,
  diag: string[],
  deadline: number,
  progress: TraceProgress
): Promise<void> {
  const found = splitLinks(result.links.join('\n')).preset
  if (found.length === 0) return
  if (video) {
    result.unmatchedPresets = found.slice(0, 3)
    return
  }
  const budget = Math.max(1500, Math.min(3500, deadline - Date.now() - 300))
  const checked = await validatePresets(found.map((url) => ({ url, origin: 'creator' as const })), budget)
  result.presets = checked.filter((p) => p.state !== 'dead')
  result.deadPresets = checked.length - result.presets.length
  result.status.preset = result.presets.some((p) => p.state === 'alive') ? 'found' : result.presets.length > 0 ? 'unverified' : 'dead'
  diag.push(`Link preset dari link-in-bio: ${found.length}`)
  await progress(4, result.presets.length > 0 ? 'done' : 'fail')
}
