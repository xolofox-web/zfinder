// lib/trace.ts
// Penelusuran sumber preset lewat profil kreator (dipakai kalau video tidak mencantumkan preset,
// atau langsung lewat /telusuri @username):
//   01 Profil TikTok       -> baca bio / tautan bio kreator
//   02 Sumber kreator      -> cari sumber publik milik kreator dari bio / link-in-bio: Saluran WhatsApp,
//                             Channel Telegram, Channel YouTube, dan halaman website (mis. halaman unduhan)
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
import { readYoutubeSource, youtubeRefFromUrl, youtubeGuessFromHandle, type YoutubeRef } from '@/lib/trace-sources'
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
  | 'group-unreadable' // hanya grup WhatsApp yang ditemukan; isinya tidak bisa dibaca otomatis
  | 'posts-inaccessible' // saluran ditemukan, postingannya tidak dapat diakses
  | 'no-match' // postingan tersedia, tidak ada video yang cocok
  | 'match-no-preset' // video cocok, tidak ada URL preset
  | 'preset-unreachable' // URL preset ditemukan, tidak dapat diakses

export type SourceKind = 'whatsapp' | 'telegram' | 'youtube' | 'web' | 'instagram' | 'comment'

export type PresetCandidate = {
  url: string
  state: 'alive' | 'dead' | 'unknown'
  httpStatus?: number
  origin: 'post' | 'creator' // dari postingan yang cocok, atau dari halaman/deskripsi kreator (belum terbukti cocok)
  via?: string // jalur penemuan, ditampilkan ke pengguna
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
  waGroupUrl?: string // Grup WhatsApp ditemukan (isinya tidak bisa dibaca, hanya tombol)
  instagramUrl?: string // profil Instagram kreator (terlepas dari berhasil dibaca atau tidak)
  links: string[] // semua link yang terbaca (untuk dicari link preset-nya)
  extra: string[] // link lain milik kreator yang layak ditampilkan ke pengguna
  checked: { url: string; ok: boolean }[] // halaman yang dibuka saat penelusuran, dan apakah berhasil dibuka
  diag: string[] // catatan teknis tiap langkah (untuk admin / debugging)
  // --- pengembangan pencocokan ---
  video?: VideoInfo // video yang dicari (kosong pada penelusuran manual /telusuri)
  status: TraceStatus
  failure?: FailureCode // alasan utama kalau belum ada preset yang terverifikasi
  postsSource?: { kind: SourceKind; url: string; count: number } // sumber postingan yang cocok (atau yang terbaca)
  sources: SourceKind[] // semua jenis sumber milik kreator yang ditemukan
  match?: TraceMatchInfo
  presets: PresetCandidate[] // hasil utama (sudah dedupe & divalidasi); mati tidak ikut
  deadPresets: number // jumlah URL preset yang ditemukan tapi tidak dapat diakses
  unmatchedPresets: string[] // link preset di halaman kreator yang TIDAK terbukti cocok dengan video
}

// ---------- teks penjelasan (/alur) ----------

export const TRACE_INFO_TEXT = `🧭 <b>ALUR PENELUSURAN PRESET ALIGHT MOTION</b>

<b>01 · PENELUSURAN PROFIL TIKTOK</b>
<blockquote>Sistem mengenali kreator pemilik video, membaca bio dan tautan di profilnya, lalu membuka tautan itu (termasuk halaman link-in-bio seperti Linktree, Lynk.id, atau Beacons, dan link pendek).

Tujuannya menemukan Saluran WhatsApp serta sumber lain yang dibagikan kreator — apa pun jenisnya.</blockquote>

<b>02 · SUMBER KREATOR</b>
<blockquote>Dari bio dan halaman link-in-bio, sistem mencari semua sumber publik milik kreator: Saluran WhatsApp, Channel Telegram, Channel YouTube, profil Instagram, dan halaman website (misalnya halaman unduhan).

Kalau yang dibagikan cuma satu tautan "perantara" (mis. halaman unduhan, channel YouTube, atau profil Instagram) dan bukan link preset langsung, sistem membukanya dan mengikuti tautan di dalamnya beberapa tingkat, sampai ketemu link preset Alight Motion atau kehabisan waktu. Ini berlaku untuk tautan dari aplikasi mana pun, bukan cuma TikTok.

<i>Yang tetap tidak bisa dibaca dari server: isi Grup WhatsApp dan grup Telegram privat (keduanya butuh bergabung terlebih dahulu), serta profil Instagram yang mewajibkan login. Linknya tetap ditampilkan sebagai tombol supaya bisa dibuka manual.</i></blockquote>

<b>03 · PENCOCOKAN VIDEO</b>
<blockquote>Sistem mencari postingan kreator yang sama dengan video TikTok yang kamu kirim. Penilaian memakai beberapa petunjuk sekaligus: kemiripan gambar, caption, judul audio, waktu terbit, dan identitas kreator.

Kesamaan lagu saja tidak cukup, karena banyak video memakai lagu yang sama. Hasilnya diberi skor kecocokan.

<i>Semua sumber dibaca bersamaan: Saluran WhatsApp (lewat pembaca khusus ZFinder, saluran baru butuh beberapa menit untuk disinkronkan), Channel Telegram, video YouTube, dan halaman website kreator. Postingan terbaik dari semua sumber itu yang dipakai.</i></blockquote>

<b>04 · PENEMUAN PRESET ALIGHT MOTION</b>
<blockquote>Dari postingan yang cocok, sistem mengambil link preset Alight Motion, membuang duplikat dan link yang tidak terkait, lalu memeriksa apakah link-nya bisa dibuka. Link yang mati tidak ditampilkan.</blockquote>

<b>LANGSUNG KE PROFIL</b>
Mau melewati pencarian video? Kirim <code>/telusuri @username</code> atau tempel link profil TikTok kreatornya.

<b>HASIL AKHIR</b>
ZFinder menampilkan hanya preset yang berkaitan dengan video yang kamu cari. Kalau tidak ada yang cocok, kamu akan diberi tahu, bukan diberi tebakan.

<i>Catatan: keberhasilan bergantung pada tautan di bio TikTok, akses publik ke postingan kreator, dan apakah kreator benar-benar membagikan link preset.</i>

<b>ZFinder — Preset Finder</b>
<i>Simple Search. Smart Discovery. Easy Access.</i>`

// ---------- tampilan progres ----------

const ICON: Record<StepState, string> = { wait: '⬜', run: '⏳', done: '✅', fail: '❌', skip: '➖' }

export function renderTraceProgress(handleName: string, s: StepState[], manual = false, link = false): string {
  const st = (i: number): StepState => s[i] ?? 'wait'
  return (
    '🧭 <b>Menelusuri sumber preset</b>\n' +
    (link
      ? `ZFinder membuka tautan <b>${escapeHtml(handleName)}</b> sampai ketemu link preset.\n\n`
      : manual
      ? `ZFinder menelusuri profil <b>@${escapeHtml(handleName)}</b> langsung.\n\n`
      : `Video tidak mencantumkan preset, jadi ZFinder menelusuri profil <b>@${escapeHtml(handleName)}</b>.\n\n`) +
    `${ICON[st(0)]} 01 · Profil TikTok\n` +
    `${ICON[st(1)]} 02 · Sumber kreator\n` +
    `${ICON[st(2)]} 03 · Pencocokan video\n` +
    `${ICON[st(3)]} 04 · Penemuan preset`
  )
}

// Penjelasan kegagalan untuk pengguna (satu kalimat tiap kondisi).
export function describeFailure(code: FailureCode, _handleName?: string): string {
  switch (code) {
    case 'profile-unreadable':
      return 'Profil TikTok tidak bisa dibaca (akun privat atau diblokir TikTok).'
    case 'bio-no-link':
      return 'Bio tidak punya tautan, dan pencarian lain (deskripsi, komentar kreator, web) belum menemukan sumbernya.'
    case 'bio-link-unreachable':
      return 'Tautan bio tidak bisa dibuka dari server. Coba lewat tombol di bawah.'
    case 'channel-not-found':
      return 'Tidak ada tautan Saluran WhatsApp di tautan bio.'
    case 'group-unreadable':
      return 'Kreator hanya membagikan link Grup WhatsApp. Isinya tidak bisa dibaca otomatis (perlu bergabung) — buka sendiri lewat tombol di bawah.'
    case 'posts-inaccessible':
      return 'Postingan saluran belum tersedia. Coba lagi beberapa menit lagi, atau buka salurannya lewat tombol di bawah.'
    case 'no-match':
      return 'Tidak ada postingan yang cocok dengan video ini.'
    case 'match-no-preset':
      return 'Postingan cocok, tapi link preset ada di halaman lain. Buka lewat tombol di bawah.'
    case 'preset-unreachable':
      return 'Link preset ditemukan tapi tidak bisa dibuka (mungkin sudah dihapus).'
  }
}

// ---------- host yang dikenal ----------

const isTikTok = (h: string) => h === 'tiktok.com' || h.endsWith('.tiktok.com')
const isWhatsApp = (h: string) => h === 'whatsapp.com' || h === 'www.whatsapp.com'
const isTikWM = (h: string) => h === 'tikwm.com' || h === 'www.tikwm.com'
const isReader = (h: string) => h === 'r.jina.ai'
const isTelegram = (h: string) => h === 't.me'
const isInstagram = (h: string) => h === 'instagram.com' || h.endsWith('.instagram.com')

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

// Cari tautan GRUP WhatsApp (beda dari Saluran/channel). Isinya tidak bisa dibaca dari server (butuh
// bergabung), jadi hanya dikenali & ditampilkan sebagai tombol, tidak pernah dibuka isinya.
const WA_GROUP_RE = /(?:https?:\/\/)?chat\.whatsapp\.com\/(?:invite\/)?([A-Za-z0-9]{10,34})/i

export function findWhatsAppGroup(text: string): string | undefined {
  const t = decodeEntities(text)
  const m = t.match(WA_GROUP_RE) ?? t.replace(/%2F/gi, '/').replace(/%3A/gi, ':').match(WA_GROUP_RE)
  return m ? `https://chat.whatsapp.com/${m[1]}` : undefined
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

// ---------- membaca profil Instagram (upaya terbaik) ----------
// Instagram hampir selalu menolak permintaan server tanpa login (halaman verifikasi / "log in to continue"),
// jadi ini murni upaya terbaik: (a) halaman profil langsung (kadang masih memuat og:description publik),
// (b) pembaca halaman r.jina.ai (cara cadangan yang sama dipakai untuk profil TikTok yang diblokir).
// Kalau keduanya gagal, dilaporkan apa adanya lewat diag — tidak dipaksakan/ditebak.
function instagramUsername(url: string): string | null {
  try {
    const u = new URL(url)
    if (!isInstagram(u.hostname.toLowerCase())) return null
    const seg = u.pathname.split('/').filter(Boolean)[0]
    if (!seg || /^(p|reel|reels|tv|stories|explore|accounts|direct)$/i.test(seg)) return null
    return /^[A-Za-z0-9._]{1,30}$/.test(seg) ? seg : null
  } catch {
    return null
  }
}

async function readInstagramProfile(
  url: string,
  diag: string[],
  deadline: number
): Promise<{ ok: boolean; text: string; links: string[] }> {
  const name = instagramUsername(url)
  const profileUrl = name ? `https://www.instagram.com/${name}/` : url
  if (!name) {
    diag.push(`Instagram: tautan bukan halaman profil (${url})`)
    return { ok: false, text: '', links: [] }
  }

  const a = await fetchPage(profileUrl, isInstagram, { ms: 5000 })
  if (a.text && !looksBlocked(a.text) && !/log in|masuk ke instagram/i.test(a.text.slice(0, 4000))) {
    const desc = metaContent(a.text, 'og:description') ?? ''
    const links = [...new Set([...collectLinks(a.text), ...collectLinks(desc)])]
    diag.push(`Instagram @${name}: halaman langsung OK`)
    return { ok: true, text: `${desc}\n${a.text}`.slice(0, 6000), links }
  }
  diag.push(`Instagram @${name}: halaman langsung tidak bisa dibaca (perlu login / diblokir)`)

  if (Date.now() > deadline - 4000) return { ok: false, text: '', links: [] }
  const b = await fetchPage(`https://r.jina.ai/https://www.instagram.com/${name}/`, isReader, { ms: 9000, accept: 'text/plain' })
  if (b.text && b.text.length > 200 && !looksBlocked(b.text) && !/log in|masuk ke instagram/i.test(b.text.slice(0, 2000))) {
    diag.push(`Instagram @${name}: pembaca halaman OK`)
    return { ok: true, text: b.text.slice(0, 6000), links: collectLinks(b.text) }
  }
  diag.push(`Instagram @${name}: pembaca halaman juga gagal (${b.note || 'perlu login'})`)
  return { ok: false, text: '', links: [] }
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
  waGroupUrl?: string // Grup WhatsApp (bukan Saluran): isinya tidak bisa dibaca, hanya ditampilkan
  telegram: string[] // Channel Telegram publik milik kreator (sumber postingan yang bisa dibaca)
  youtube: YoutubeRef[] // Channel YouTube yang ditautkan kreator
  instagramUrl?: string // profil Instagram kreator (untuk tombol, terlepas dari berhasil dibaca atau tidak)
  instagramPages: ChannelPost[] // profil Instagram yang berhasil dibaca (upaya terbaik)
  pages: ChannelPost[] // halaman website yang berhasil dibuka (dianggap satu "postingan" tiap halaman)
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

// Halaman website kreator dibaca sebagai satu "postingan": teks halaman + semua link di dalamnya.
function pagePost(url: string, html: string, links: string[]): ChannelPost {
  const text = htmlToText(html.replace(/<(script|style|noscript|svg)\b[\s\S]*?<\/\1>/gi, ' ')).replace(/\s+/g, ' ').slice(0, 3000)
  return { id: `web:${canonicalUrl(url)}`, source: 'web', url, text, links: links.slice(0, 80), thumbUrl: metaContent(html, 'og:image') }
}

// Keadaan penjelajahan tautan: dipakai untuk tautan bio, dan lagi untuk tautan dari video (deskripsi / komentar).
type Disc = {
  links: string[]
  extra: string[]
  pages: ChannelPost[]
  checked: { url: string; ok: boolean }[]
  seen: Set<string>
  channelUrl?: string
  waGroupUrl?: string // Grup WhatsApp (isinya tidak bisa dibaca; hanya tombol)
  skip?: string // tautan yang tidak perlu jadi tombol tambahan (mis. tautan bio)
}

// Tautan undangan grup WhatsApp tidak bisa dibaca, tapi layak jadi tombol.
const isWaGroup = (u: string) => /^https:\/\/chat\.whatsapp\.com\//i.test(u)

// Jelajahi tautan sampai ketemu sumber milik kreator: buka halaman (https & situs publik saja), ikuti link pendek,
// kenali Saluran WhatsApp / Channel Telegram / Channel YouTube, kumpulkan semua link di dalamnya. Dari tiap halaman,
// tautan yang tampak relevan (link pendek, link-in-bio, atau bertuliskan saluran / WhatsApp / preset) dibuka sampai
// 2 tingkat. Halaman channel Telegram / YouTube / WhatsApp tidak dibuka di sini (postingannya dibaca di langkah 03).
const MAX_DEPTH = Math.max(1, Number(process.env.TRACE_MAX_DEPTH ?? 2) || 2)
const LINKS_PER_PAGE = Math.max(1, Number(process.env.TRACE_LINKS_PER_PAGE ?? 3) || 3)

async function discover(seeds: string[], st: Disc, diag: string[], deadline: number, maxOpen = 6): Promise<void> {
  const add = (more: string[]) => more.forEach((l) => !st.links.includes(l) && st.links.push(l))
  const addExtra = (more: string[]) =>
    more.forEach((l) => {
      if (l === st.skip || (isNoise(l) && !isWaGroup(l) && !findChannel(l)) || isHub(hostOf(l)) || st.extra.includes(l) || st.extra.length >= 8) return
      st.extra.push(l)
    })
  const hasTelegram = () => st.links.some((l) => !!telegramChannelName(l))
  const queue: { url: string; depth: number }[] = seeds.filter((u) => !st.seen.has(u)).map((url) => ({ url, depth: 0 }))
  let opened = 0
  while (queue.length > 0 && !(st.channelUrl && hasTelegram()) && opened < maxOpen) {
    if (Date.now() > deadline) {
      diag.push('Waktu penelusuran habis sebelum semua tautan diperiksa')
      break
    }
    const item = queue.shift()!
    let url = item.url
    let host = hostOf(url)
    if (!host || st.seen.has(url)) continue
    st.seen.add(url)
    add([url])
    // Tautan itu sendiri adalah Saluran WhatsApp.
    const direct = findChannel(url)
    if (direct) {
      st.channelUrl ??= direct
      continue
    }
    if (telegramChannelName(url) || youtubeRefFromUrl(url) || isWaGroup(url)) {
      addExtra([url])
      continue
    }
    // Video YouTube: baca deskripsi & channel-nya dari halaman tontonan.
    if (isYoutubeVideoUrl(url)) {
      const yt = await youtubeVideoMeta(url)
      diag.push(`Video YouTube: ${yt ? `deskripsi dibaca (${yt.links.length} link)` : 'gagal dibaca'}`)
      addExtra([url])
      if (yt) {
        add([...yt.links, ...(yt.channelId ? [`https://www.youtube.com/channel/${yt.channelId}`] : [])])
        if (st.pages.length < 6) st.pages.push({ id: `web:${canonicalUrl(url)}`, source: 'web', url, text: yt.text, links: yt.links })
        const ch = findChannel(yt.text)
        if (ch) st.channelUrl ??= ch
        if (item.depth < MAX_DEPTH) for (const l of yt.links.filter((x) => !isNoise(x)).slice(0, LINKS_PER_PAGE)) queue.push({ url: l, depth: item.depth + 1 })
      }
      continue
    }
    const directGroup = findWhatsAppGroup(url)
    if (directGroup) {
      st.waGroupUrl ??= directGroup
      addExtra([url])
      continue
    }
    // Profil Instagram: dibaca sebisanya (hampir selalu butuh login, jadi sering gagal dan hanya jadi tombol).
    if (isInstagram(host) && instagramUsername(url)) {
      const r = await readInstagramProfile(url, diag, deadline)
      addExtra([url])
      if (r.ok) {
        add(r.links)
        addExtra(r.links)
        if (st.pages.length < 6) st.pages.push({ id: `instagram:${canonicalUrl(url)}`, source: 'instagram', url, text: r.text, links: r.links.slice(0, 80) })
        const ch = findChannel(r.text)
        if (ch) st.channelUrl ??= ch
        if (item.depth < MAX_DEPTH && splitLinks(r.links.join('\n')).preset.length === 0) {
          for (const l of r.links.filter((x) => !isNoise(x)).slice(0, LINKS_PER_PAGE)) queue.push({ url: l, depth: item.depth + 1 })
        }
      }
      continue
    }
    if (isNoCrawl(host)) {
      addExtra([url])
      continue
    }

    // Link pendek: ikuti redirect-nya untuk tahu tujuan akhir.
    if (isShort(host)) {
      const fin = await resolveRedirects(url)
      diag.push(`Link pendek ${host}: ${fin ? `menuju ${hostOf(fin)}` : 'redirect gagal diikuti'}`)
      if (!fin) {
        st.checked.push({ url, ok: false })
        continue
      }
      url = fin
      host = hostOf(fin)
      add([fin])
      const ch = findChannel(fin)
      if (ch) {
        st.channelUrl ??= ch
        continue
      }
      const gp = findWhatsAppGroup(fin)
      if (gp) {
        st.waGroupUrl ??= gp
        addExtra([fin])
        continue
      }
      if (st.seen.has(url) || isNoCrawl(host) || telegramChannelName(url) || youtubeRefFromUrl(url) || isWaGroup(url)) {
        addExtra([url])
        continue
      }
      st.seen.add(url)
    }

    const pg = await fetchPage(url, () => true)
    opened++
    st.checked.push({ url, ok: !!pg.text })
    diag.push(`Buka ${host}: ${pg.text ? 'OK' : `gagal (${pg.note})`}`)
    addExtra([url])
    if (!pg.text) continue

    const found = [...new Set([...collectLinks(pg.text), ...pageLinks(pg.text, url)])]
    add(found)
    addExtra(found)
    if (st.pages.length < 6) st.pages.push(pagePost(url, pg.text, found))
    const ch = findChannel(pg.text)
    if (ch) st.channelUrl ??= ch
    const gp = findWhatsAppGroup(pg.text)
    if (gp) st.waGroupUrl ??= gp

    // Halaman ini sudah memuat link preset? Tidak perlu menjelajah lebih jauh dari sini.
    const already = splitLinks(found.join('\n')).preset.length > 0
    // Tingkat berikutnya (sampai 2 tingkat): tautan yang tampak mengarah ke saluran / YouTube / Instagram / preset.
    if (!already && item.depth < MAX_DEPTH) {
      const rank = (l: string): number => {
        const h = hostOf(l)
        if (!h || h === host || st.seen.has(l) || isNoise(l)) return 0
        if (findChannel(l) || telegramChannelName(l) || youtubeRefFromUrl(l) || isWaGroup(l)) return 3
        if (isYoutubeVideoUrl(l)) return 2
        if (isNoCrawl(h)) return 0
        if (isShort(h) || isHub(h)) return 2
        return /channel|saluran|whatsapp|(?:^|[\/._-])(?:wa|sl)(?:$|[\/._-])|preset|download|unduh|join/i.test(l) ? 1 : 0
      }
      found
        .map((l) => ({ l, r: rank(l) }))
        .filter((x) => x.r > 0)
        .sort((x, y) => y.r - x.r)
        .slice(0, LINKS_PER_PAGE)
        .forEach((x) => queue.push({ url: x.l, depth: item.depth + 1 }))
    }
  }
}

// Channel Telegram dan YouTube dari kumpulan tautan.
function deriveSources(links: string[], diag: string[]): { telegram: string[]; youtube: YoutubeRef[] } {
  const telegram = [...new Set(links.map((l) => telegramChannelName(l)).filter((n): n is string => !!n))].slice(0, 2)
  if (telegram.length > 0) diag.push(`Channel Telegram kreator: ${telegram.map((n) => '@' + n).join(', ')}`)
  const youtube: YoutubeRef[] = []
  for (const l of links) {
    const ref = youtubeRefFromUrl(l)
    if (ref && !youtube.some((y) => y.pageUrl === ref.pageUrl) && youtube.length < 2) youtube.push(ref)
  }
  if (youtube.length > 0) diag.push(`Channel YouTube kreator: ${youtube.map((y) => y.pageUrl).join(', ')}`)
  const ig = links.filter((l) => /(^|\.)instagram\.com$/.test(hostOf(l))).slice(0, 2)
  if (ig.length > 0) diag.push(`Instagram kreator: ${ig.join(', ')} (tidak bisa dibaca dari server, hanya ditampilkan sebagai tombol)`)
  return { telegram, youtube }
}

// Nama & deskripsi publik Saluran WhatsApp (halaman pratinjau web).
async function loadChannelMeta(
  channelUrl: string | undefined,
  st: Disc,
  diag: string[]
): Promise<{ name?: string; desc?: string }> {
  if (!channelUrl) {
    diag.push('Saluran WhatsApp: tidak ditemukan di bio / link-in-bio')
    return {}
  }
  diag.push(`Saluran WhatsApp: ${channelUrl}`)
  const page = await fetchPage(channelUrl, isWhatsApp, { ms: 4000 })
  if (!page.text) {
    diag.push(`Halaman saluran: gagal (${page.note})`)
    return {}
  }
  const name = metaContent(page.text, 'og:title')
  const desc = metaContent(page.text, 'og:description')
  diag.push(`Halaman saluran: OK · nama: ${name ?? '-'} · deskripsi: ${desc ? 'ada' : 'kosong'}`)
  for (const l of collectLinks(`${desc ?? ''} ${page.text}`)) if (!st.links.includes(l)) st.links.push(l)
  return { name, desc }
}

// ---------- video YouTube (deskripsi dari halaman tontonan) ----------

const isYoutubeHost = (h: string) => h === 'youtube.com' || h.endsWith('.youtube.com') || h === 'youtu.be'

export function isYoutubeVideoUrl(url: string): boolean {
  try {
    const u = new URL(url)
    const h = u.hostname.toLowerCase()
    if (h === 'youtu.be') return u.pathname.length > 3
    if (!(h === 'youtube.com' || h.endsWith('.youtube.com'))) return false
    return /^\/(watch|shorts\/|live\/)/.test(u.pathname)
  } catch {
    return false
  }
}

const ytMeta = new TtlCache<{ text: string; links: string[]; channelId?: string } | null>(300)

async function youtubeVideoMeta(url: string): Promise<{ text: string; links: string[]; channelId?: string } | null> {
  const hit = ytMeta.get(url)
  if (hit !== undefined) return hit
  const pg = await fetchPage(url, isYoutubeHost, { ms: 5000 })
  let out: { text: string; links: string[]; channelId?: string } | null = null
  if (pg.text) {
    const raw = pg.text.match(/"shortDescription":"((?:[^"\\]|\\.)*)"/)?.[1]
    let desc = ''
    if (raw) {
      try {
        desc = JSON.parse(`"${raw}"`) as string
      } catch {
        desc = raw
      }
    }
    const title = decodeEntities(pg.text.match(/<meta property="og:title" content="([^"]*)"/)?.[1] ?? '')
    const channelId = pg.text.match(/"channelId":"(UC[\w-]{22})"/)?.[1]
    if (desc || title) out = { text: [title, desc].filter(Boolean).join('\n').slice(0, 4000), links: collectLinks(desc), channelId }
  }
  ytMeta.set(url, out, out ? 30 * MIN : 3 * MIN)
  return out
}

// ---------- tautan dari VIDEO itu sendiri (deskripsi + komentar kreator) ----------

const platformOf = (url: string): 'tiktok' | 'youtube' | 'instagram' | 'other' => {
  const h = hostOf(url)
  if (isTikTok(h)) return 'tiktok'
  if (isYoutubeHost(h)) return 'youtube'
  if (h === 'instagram.com' || h.endsWith('.instagram.com')) return 'instagram'
  return 'other'
}

type VideoSeeds = { links: string[]; presets: string[]; texts: string[]; fromComments: boolean }
const vseedCache = new TtlCache<VideoSeeds>(500)
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

// Komentar & balasan KREATOR pada video TikTok lewat API publik TikWM (maks 1 permintaan / detik).
// Kreator sering menaruh link saluran / preset di komentar atau di balasan komentar "mw preset?".
async function readCreatorComments(video: VideoInfo, author: string, diag: string[], deadline: number): Promise<string[]> {
  const target = video.id ? `https://www.tiktok.com/@${author}/video/${video.id}` : video.url
  const call = async (path: string): Promise<Record<string, unknown> | null> => {
    for (let attempt = 0; attempt < 2; attempt++) {
      if (Date.now() > deadline) return null
      const pg = await fetchPage(`https://www.tikwm.com/api/${path}`, isTikWM, { ms: 5000, accept: 'application/json' })
      if (!pg.text) {
        diag.push(`Komentar TikWM: gagal (${pg.note})`)
        return null
      }
      try {
        const j = JSON.parse(pg.text) as { code?: number; msg?: string; data?: Record<string, unknown> }
        if (j.code === 0 && j.data) return j.data
        if (/limit/i.test(j.msg ?? '') && attempt === 0) {
          await sleep(1200)
          continue
        }
        diag.push(`Komentar TikWM: ${j.msg ?? 'tidak ada data'}`)
        return null
      } catch {
        diag.push('Komentar TikWM: balasan bukan JSON')
        return null
      }
    }
    return null
  }
  type Cm = { id?: string; text?: string; reply_total?: number; user?: { unique_id?: string; uniqueId?: string } }
  const uid = (c: Cm) => String(c.user?.unique_id ?? c.user?.uniqueId ?? '').toLowerCase()
  const me = author.toLowerCase()
  const list = await call(`comment/list?url=${encodeURIComponent(target)}&count=50&cursor=0`)
  const comments = ((list?.comments as Cm[] | undefined) ?? []).filter((c) => typeof c === 'object' && c)
  diag.push(`Komentar TikTok dibaca: ${comments.length}`)
  const texts: string[] = comments.filter((c) => uid(c) === me && c.text).map((c) => c.text as string)

  // Komentar yang punya balasan: komentar kreator sendiri lebih dulu, lalu yang bertanya soal preset.
  const bait = /preset|mau|mw|minta|req|link|xml|cara|share|gimana|dm|tutor/i
  const withReplies = comments
    .filter((c) => (c.reply_total ?? 0) > 0 && c.id)
    .sort((a, b) => Number(uid(b) === me) * 4 + Number(bait.test(b.text ?? '')) * 2 - (Number(uid(a) === me) * 4 + Number(bait.test(a.text ?? '')) * 2))
    .slice(0, 4)
  for (const c of withReplies) {
    await sleep(1100)
    const vid = video.id ? `&video_id=${encodeURIComponent(video.id)}` : ''
    const r = await call(`comment/reply?url=${encodeURIComponent(target)}${vid}&comment_id=${encodeURIComponent(String(c.id))}&count=50&cursor=0`)
    const replies = ((r?.comments as Cm[] | undefined) ?? []).filter((x) => typeof x === 'object' && x)
    for (const x of replies) if (uid(x) === me && x.text) texts.push(x.text)
  }
  diag.push(`Komentar & balasan kreator (@${author}): ${texts.length}`)
  if (texts.length > 0) diag.push(`Isi komentar kreator: ${texts.slice(0, 3).map((x) => x.replace(/\s+/g, ' ').slice(0, 90)).join(' | ')}`)
  return texts
}

// Kumpulkan tautan dari deskripsi video + komentar kreator. Di-cache per video.
async function videoSeeds(video: VideoInfo, author: string, diag: string[], deadline: number): Promise<VideoSeeds> {
  const key = video.id ?? canonicalUrl(video.url)
  const hit = vseedCache.get(key)
  if (hit) {
    diag.push(`Tautan dari video: dari cache (${hit.links.length})`)
    return hit
  }
  const texts: string[] = []
  const cap = video.caption ?? ''
  let commentTexts: string[] = []
  if (platformOf(video.url) === 'tiktok' && isValidHandle(author)) {
    commentTexts = await readCreatorComments(video, author, diag, deadline).catch((e) => {
      diag.push(`Komentar: gagal (${e instanceof Error ? e.message : 'error'})`)
      return []
    })
  }
  texts.push(...commentTexts)
  const all = [cap, ...commentTexts].join('\n')
  // collectLinks membuang whatsapp.com sebagai "boilerplate", jadi saluran & grup WhatsApp diambil terpisah.
  const wa = [
    ...[...all.matchAll(new RegExp(CHANNEL_RE.source, 'gi'))].map((m) => `https://www.whatsapp.com/channel/${m[1]}`),
    ...[...all.matchAll(/https?:\/\/chat\.whatsapp\.com\/[A-Za-z0-9]{10,40}/gi)].map((m) => m[0]),
  ]
  const out: VideoSeeds = {
    links: [...new Set([...wa, ...collectLinks(all).filter((l) => !isNoise(l))])],
    presets: splitLinks(all).preset,
    texts,
    fromComments: collectLinks(commentTexts.join('\n')).length > 0 || /whatsapp\.com\/channel|wa\.me\/channel|chat\.whatsapp\.com/i.test(commentTexts.join('\n')),
  }
  diag.push(`Tautan dari deskripsi / komentar video: ${out.links.length}${out.presets.length > 0 ? ` (link preset: ${out.presets.length})` : ''}`)
  vseedCache.set(key, out, out.links.length > 0 ? 30 * MIN : 5 * MIN)
  return out
}

// Telusuri tautan dari video sebagai sumber tambahan di atas sumber dari bio.
async function expandFromVideo(base: CreatorSource, seeds: VideoSeeds, diag: string[], deadline: number): Promise<CreatorSource> {
  const fresh = seeds.links.filter((l) => !base.links.includes(l) || (findChannel(l) && !base.channelUrl))
  if (fresh.length === 0) return base
  const st: Disc = {
    links: [...base.links],
    extra: [...base.extra],
    pages: [...base.pages, ...base.instagramPages],
    checked: [...base.checked],
    seen: new Set(base.checked.map((c) => c.url)),
    channelUrl: base.channelUrl,
    waGroupUrl: base.waGroupUrl,
    skip: base.bioLink,
  }
  await discover(fresh, st, diag, deadline)
  const { telegram, youtube } = deriveSources(st.links, diag)
  const meta = st.channelUrl && st.channelUrl !== base.channelUrl ? await loadChannelMeta(st.channelUrl, st, diag) : { name: base.channelName, desc: base.channelDesc }
  return {
    ...base,
    channelUrl: st.channelUrl,
    waGroupUrl: st.waGroupUrl ?? base.waGroupUrl,
    instagramUrl: base.instagramUrl ?? st.links.find((l) => isInstagram(hostOf(l))),
    instagramPages: st.pages.filter((p) => p.source === 'instagram'),
    channelName: meta.name ?? base.channelName,
    channelDesc: meta.desc ?? base.channelDesc,
    telegram: [...new Set([...base.telegram, ...telegram])].slice(0, 2),
    youtube: [...base.youtube, ...youtube.filter((y) => !base.youtube.some((b) => b.pageUrl === y.pageUrl))].slice(0, 2),
    pages: st.pages.filter((p) => p.source !== 'instagram'),
    links: st.links,
    extra: st.extra,
    checked: st.checked,
  }
}

// ---------- langkah 01 + 02: profil & sumber kreator (di-cache per kreator) ----------

type Prof = { via: NonNullable<TraceResult['via']>; bioLink?: string; signature?: string }

async function resolveCreator(
  name: string,
  progress: TraceProgress,
  t0: number,
  video: VideoInfo | undefined,
  text?: string // penelusuran dari tautan yang ditempel pengguna (tanpa profil TikTok)
): Promise<CreatorSource> {
  // Profil hanya dibaca untuk video TikTok. Video dari aplikasi lain (mis. Instagram) tidak boleh dicocokkan
  // dengan akun TikTok yang kebetulan bernama sama.
  const platform = text !== undefined ? 'link' : video ? platformOf(video.url) : 'tiktok'
  const readsProfile = platform === 'tiktok' || platform === 'other'
  const ckey = `${platform}:${name.toLowerCase()}`
  const cached = text === undefined ? creatorCache.get(ckey) : undefined
  if (cached) {
    await progress(1, cached.profile === 'ok' ? 'done' : 'fail')
    await progress(2, cached.profile !== 'ok' ? 'skip' : hasAnySource(cached) ? 'done' : 'fail')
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
  let prof: Prof | null = readsProfile && isValidHandle(name) ? await readProfile(name, diag, t0 + 18_000) : null
  if (readsProfile && !isValidHandle(name)) diag.push('Nama pengguna tidak valid')
  if (!readsProfile) diag.push(platform === 'link' ? 'Penelusuran dari tautan: profil TikTok dilewati' : `Video ${platform}: profil TikTok dilewati`)
  let profileOk = !!prof
  if (!prof) {
    await progress(1, readsProfile ? 'fail' : 'skip')
    // Profil tidak terbaca: jangan berhenti kalau deskripsi video sendiri memuat tautan yang bisa ditelusuri.
    const cap = text ?? video?.caption ?? ''
    if (cap && (collectLinks(cap).length > 0 || findChannel(cap))) {
      diag.push('Profil tidak terbaca; memakai tautan dari deskripsi video')
      prof = { via: 'caption', signature: cap }
    } else {
      const src: CreatorSource = {
        profile: 'unreadable', hadSeeds: false, bioLinkState: 'none', telegram: [], youtube: [], instagramPages: [], pages: [], links, extra, checked: [], diag,
      }
      if (text === undefined) creatorCache.set(ckey, src, 10 * MIN)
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

  // Buka tautan di profil (lihat discover()): cari Saluran WhatsApp, Channel Telegram, Channel YouTube, dan halaman website.
  const st: Disc = { links, extra, pages: [], checked: [], seen: new Set(), channelUrl, skip: bioLink }
  await discover(seeds, st, diag, t0 + 25_000)
  channelUrl = st.channelUrl
  const waGroupUrl = st.waGroupUrl ?? findWhatsAppGroup(`${bioLink ?? ''} ${bio ?? ''}`)
  const pages = st.pages.filter((p) => p.source !== 'instagram')
  const instagramPages = st.pages.filter((p) => p.source === 'instagram')
  const checked = st.checked

  const { telegram, youtube } = deriveSources(links, diag)
  const instagramUrl = links.find((l) => isInstagram(hostOf(l)))
  if (waGroupUrl) diag.push(`Grup WhatsApp: ${waGroupUrl} (isinya tidak bisa dibaca otomatis, perlu bergabung, hanya ditampilkan sebagai tombol)`)
  if (pages.length > 0) diag.push(`Halaman website kreator yang terbaca: ${pages.length}`)

  const meta = await loadChannelMeta(channelUrl, st, diag)
  const channelName = meta.name
  const channelDesc = meta.desc
  await progress(
    2,
    channelUrl || telegram.length > 0 || youtube.length > 0 || pages.length > 0 || instagramPages.length > 0 ? 'done' : 'fail'
  )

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
    waGroupUrl,
    telegram,
    youtube,
    instagramUrl,
    instagramPages,
    pages,
    links,
    extra,
    checked,
    diag,
  }
  if (text === undefined) creatorCache.set(ckey, src, hasAnySource(src) ? 6 * HOUR : 30 * MIN)
  return src
}

// ---------- validasi & pemilihan hasil ----------

// Label jalur penemuan preset (ditampilkan ke pengguna)
const VIA_SOURCE: Record<string, string> = {
  whatsapp: 'saluran WhatsApp', stored: 'saluran WhatsApp', telegram: 'channel Telegram',
  youtube: 'YouTube', instagram: 'Instagram', web: 'website', comment: 'komentar / deskripsi video',
}

async function validatePresets(
  cands: { url: string; origin: PresetCandidate['origin']; via?: string }[],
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
      return { url: c.url, state, httpStatus: r?.status || undefined, origin: c.origin, via: c.via }
    })
  )
}

// Ada setidaknya satu sumber milik kreator yang bisa dibaca postingannya?
function hasAnySource(src: CreatorSource): boolean {
  return !!src.channelUrl || src.telegram.length > 0 || src.youtube.length > 0 || src.pages.length > 0 || src.instagramPages.length > 0
}

function pickFailure(r: TraceResult, src: CreatorSource): FailureCode | undefined {
  if (r.presets.some((p) => p.state === 'alive' || p.state === 'unknown')) return undefined
  const s = r.status
  if (s.profile === 'unreadable' && !hasAnySource(src)) return 'profile-unreadable'
  if (!hasAnySource(src) && r.status.posts !== 'read') {
    if (!src.hadSeeds) return 'bio-no-link'
    if (src.bioLinkState === 'failed') return 'bio-link-unreachable'
    if (src.waGroupUrl) return 'group-unreadable'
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

type ReadAll = {
  posts: ChannelPost[]
  counts: Partial<Record<SourceKind, number>>
  urls: Partial<Record<SourceKind, string>>
  pending: boolean // saluran WhatsApp baru, masih menunggu worker
}

// Baca semua sumber postingan milik kreator bersamaan. Satu sumber gagal tidak membatalkan yang lain.
async function readAllSources(
  src: CreatorSource,
  handleName: string,
  video: VideoInfo | undefined,
  deadline: number,
  diag: string[],
  limit: number,
  guessYoutube: boolean
): Promise<ReadAll> {
  const out: ReadAll = { posts: [], counts: {}, urls: {}, pending: false }
  const add = (kind: SourceKind, url: string | undefined, got: ChannelPost[]) => {
    if (got.length === 0) return
    out.counts[kind] = (out.counts[kind] ?? 0) + got.length
    if (url) out.urls[kind] ??= url
    for (const p of got) if (!out.posts.some((x) => x.id === p.id)) out.posts.push(p)
  }
  const jobs: Promise<void>[] = []
  const run = (label: string, fn: () => Promise<void>) =>
    jobs.push(fn().catch((e) => void diag.push(`${label}: gagal dibaca (${e instanceof Error ? e.message : 'error'})`)))

  if (src.channelUrl) {
    const url = src.channelUrl
    run('WhatsApp', async () => {
      const wa = await readWhatsAppPosts(url, { limit })
      diag.push(`Postingan Saluran WhatsApp (Supabase): ${wa.note}`)
      if (wa.state === 'registered' || wa.state === 'pending') out.pending = true
      add('whatsapp', url, wa.posts)
    })
  }
  for (const tg of src.telegram) {
    run('Telegram', async () => add('telegram', `https://t.me/s/${tg}`, await readTelegramPosts(tg, video, deadline, diag, video ? 3 : 1)))
  }
  // YouTube: channel yang ditautkan kreator dipercaya; tebakan dari nama pengguna harus terbukti menautkan balik ke TikTok kreator.
  const yt =
    src.youtube.length > 0
      ? src.youtube.map((ref) => ({ ref, verify: false }))
      : guessYoutube
        ? [{ ref: youtubeGuessFromHandle(handleName), verify: true }]
        : []
  for (const { ref, verify } of yt) {
    run('YouTube', async () => {
      const r = await readYoutubeSource(ref, { tiktokHandle: handleName, requireVerified: verify })
      diag.push(r.note)
      add('youtube', r.channelId ? `https://www.youtube.com/channel/${r.channelId}` : ref.pageUrl, r.posts)
    })
  }
  add('web', src.pages[0]?.url, src.pages)
  add('instagram', src.instagramUrl, src.instagramPages)

  const left = Math.max(1500, deadline - Date.now() - 4500)
  await withTimeout(Promise.all(jobs).then(() => undefined), left, undefined)
  return out
}

async function replayProgress(r: TraceResult, progress: TraceProgress) {
  const s = r.status
  await progress(1, s.profile === 'ok' || r.via === 'caption' ? 'done' : 'fail')
  await progress(2, r.channelUrl ? 'done' : s.profile === 'unreadable' && !r.via ? 'skip' : 'fail')
  await progress(3, !r.video ? 'skip' : s.match === 'matched' || s.match === 'possible' ? 'done' : s.posts === 'read' || s.posts === 'inaccessible' ? 'fail' : 'skip')
  await progress(4, r.presets.length > 0 ? 'done' : s.preset === 'skipped' ? 'skip' : 'fail')
}

// ---------- alur utama ----------


// ---------- penjelajahan lintas situs lewat nama pengguna ----------

// Situs link-in-bio / dukungan kreator yang alamatnya memakai nama pengguna.
const PROBE_PATHS = [
  'linktr.ee', 'bio.link', 'lnk.bio', 'beacons.ai', 'campsite.bio', 'solo.to', 'taplink.cc', 'heylink.me',
  'lynk.id', 'stan.store', 'direct.me', 'saweria.co', 'trakteer.id', 'sociabuzz.com', 'ko-fi.com',
]

// Halaman dianggap milik kreator ini hanya kalau menautkan balik ke TikTok-nya (bukan sekadar nama yang sama).
function mentionsTikTokHandle(text: string, handle: string): boolean {
  const h = handle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  if (new RegExp(`tiktok\\.com/@${h}(?![\\w.])`, 'i').test(text)) return true
  return new RegExp(`tiktok[^\\n]{0,60}@${h}(?![\\w.])|@${h}(?![\\w.])[^\\n]{0,60}tiktok`, 'i').test(text)
}

// Potongan isi balasan error dari API pencarian (mis. "Not enough credits"), supaya penyebab HTTP 4xx kelihatan di /tracedebug.
async function errBody(res: Response): Promise<string> {
  try {
    const x = (await res.text()).replace(/\s+/g, ' ').trim().slice(0, 110)
    return x ? ` · ${x}` : ''
  } catch {
    return ''
  }
}

// Kata kunci tambahan dari video (lagu, hashtag) untuk pencarian web saat bio kosong. Maks. 2 supaya kuota API hemat.
function keywordQueries(handle: string, video?: VideoInfo): string[] {
  const q: string[] = []
  const music = (video?.musicTitle ?? '').replace(/\s+/g, ' ').trim()
  if (music.length >= 3 && !/^(original sound|suara asli|sonido original|som original)/i.test(music)) {
    q.push(`${music.slice(0, 60)} ${handle} alight motion preset`)
  }
  const tags = [...(video?.caption ?? '').matchAll(/#([\p{L}\p{N}_]{3,30})/gu)]
    .map((m) => m[1])
    .filter((x) => !/^(fyp|foryou|foryoupage|fypシ|fy|viral|xyzbca|trending|capcut)$/i.test(x))
    .slice(0, 3)
  if (tags.length > 0) q.push(`${tags.join(' ')} ${handle} alight motion preset`)
  q.push(`${handle} alight motion xml download`)
  return q.slice(0, 2)
}

// Pencarian web resmi (opsional, diaktifkan lewat environment variable). Tanpa kunci API, bagian ini dilewati.
async function webSearch(query: string, diag: string[]): Promise<string[]> {
  const brave = process.env.BRAVE_SEARCH_API_KEY
  const gKey = process.env.GOOGLE_CSE_KEY
  const gCx = process.env.GOOGLE_CSE_CX
  const tavily = process.env.TAVILY_API_KEY
  const serper = process.env.SERPER_API_KEY
  try {
    if (tavily) {
      const res = await fetch('https://api.tavily.com/search', {
        method: 'POST',
        headers: { Authorization: `Bearer ${tavily}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ query, max_results: 10 }),
        signal: AbortSignal.timeout(6000),
        cache: 'no-store',
      })
      if (!res.ok) {
        diag.push(`Pencarian web (Tavily): HTTP ${res.status}${await errBody(res)}`)
        return []
      }
      const j = (await res.json()) as { results?: { url?: string }[] }
      return (j.results ?? []).map((r) => r.url ?? '').filter(Boolean)
    }
    if (serper) {
      const res = await fetch('https://google.serper.dev/search', {
        method: 'POST',
        headers: { 'X-API-KEY': serper, 'Content-Type': 'application/json' },
        body: JSON.stringify({ q: query, num: 10 }),
        signal: AbortSignal.timeout(6000),
        cache: 'no-store',
      })
      if (!res.ok) {
        diag.push(`Pencarian web (Serper): HTTP ${res.status}${await errBody(res)}`)
        return []
      }
      const j = (await res.json()) as { organic?: { link?: string }[] }
      return (j.organic ?? []).map((r) => r.link ?? '').filter(Boolean)
    }
    if (brave) {
      const res = await fetch(`https://api.search.brave.com/res/v1/web/search?count=10&q=${encodeURIComponent(query)}`, {
        headers: { 'X-Subscription-Token': brave, Accept: 'application/json' },
        signal: AbortSignal.timeout(4500),
        cache: 'no-store',
      })
      if (!res.ok) {
        diag.push(`Pencarian web (Brave): HTTP ${res.status}${await errBody(res)}`)
        return []
      }
      const j = (await res.json()) as { web?: { results?: { url?: string }[] } }
      return (j.web?.results ?? []).map((r) => r.url ?? '').filter(Boolean)
    }
    if (gKey && gCx) {
      const res = await fetch(`https://www.googleapis.com/customsearch/v1?key=${gKey}&cx=${gCx}&num=10&q=${encodeURIComponent(query)}`, {
        signal: AbortSignal.timeout(4500),
        cache: 'no-store',
      })
      if (!res.ok) {
        diag.push(`Pencarian web (Google CSE): HTTP ${res.status}${await errBody(res)}`)
        return []
      }
      const j = (await res.json()) as { items?: { link?: string }[] }
      return (j.items ?? []).map((r) => r.link ?? '').filter(Boolean)
    }
  } catch (e) {
    diag.push(`Pencarian web gagal (${e instanceof Error ? e.message : 'error'})`)
  }
  return []
}

// Kreator tidak menaruh tautan di bio / komentar / deskripsi: cari halamannya sendiri di situs lain memakai nama pengguna TikTok-nya
// (link-in-bio, donasi, Telegram, dan pencarian web kalau diaktifkan). Hanya halaman yang menautkan balik ke TikTok kreator yang dipakai.
async function probeByHandle(handle: string, diag: string[], deadline: number, video?: VideoInfo): Promise<string[]> {
  if (!isValidHandle(handle)) return []
  const h = handle.toLowerCase()
  const cands = new Set<string>([
    ...PROBE_PATHS.map((d) => `https://${d}/${h}`),
    `https://${h.replace(/[._]/g, '-')}.carrd.co`,
    `https://t.me/s/${h}`,
  ])
  const searched = (
    await Promise.all([
      webSearch(`${h} tiktok alight motion preset`, diag),
      webSearch(`${h} preset alight motion link`, diag),
      ...keywordQueries(h, video).map((q) => webSearch(q, diag)),
    ])
  ).flat()
  let fromSearch = 0
  for (const u of searched) {
    if (isNoise(u) || isNoCrawl(hostOf(u)) || cands.has(u)) continue
    cands.add(u)
    fromSearch++
  }
  const ok: string[] = []
  let tried = 0
  const left = Math.max(2500, deadline - Date.now())
  await withTimeout(
    Promise.all(
      [...cands].map(async (u) => {
        const pg = await fetchPage(u, () => true, { ms: 3500, hops: 2 })
        tried++
        if (!pg.text) return
        const raw = pg.text
        if (mentionsTikTokHandle(raw, h) || (u.startsWith('https://t.me/') && mentionsTikTokHandle(raw, h))) ok.push(u.replace('https://t.me/s/', 'https://t.me/'))
      })
    ),
    left,
    undefined
  )
  diag.push(`Cari lewat nama pengguna: ${cands.size} alamat dicoba (${fromSearch} dari pencarian web), ${ok.length} terbukti milik kreator`)
  return ok.slice(0, 4)
}

export async function traceCreatorSource(
  handleName: string,
  progress: TraceProgress = () => undefined,
  video?: VideoInfo,
  opts: { text?: string } = {} // text: penelusuran dari tautan yang ditempel pengguna (YouTube, saluran, website, dll.)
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
  const rkey = opts.text !== undefined ? `link:${opts.text.slice(0, 300)}` : `${handleName.toLowerCase()}:${vkey}`

  const hit = resultCache.get(rkey)
  if (hit) {
    await replayProgress(hit, progress)
    return { ...hit, diag: [...hit.diag, '(hasil penelusuran dari cache)'] }
  }

  const src0 = await resolveCreator(handleName, progress, t0, video, opts.text)
  // Tautan dari video itu sendiri (deskripsi + komentar / balasan kreator) ikut ditelusuri, meski bio kosong.
  const xdiag: string[] = []
  let vseeds: VideoSeeds = { links: [], presets: [], texts: [], fromComments: false }
  let src = src0
  if (video && Date.now() < deadline - 10_000) {
    vseeds = await videoSeeds(video, handleName, xdiag, t0 + 22_000)
    src = await expandFromVideo(src0, vseeds, xdiag, t0 + 26_000)
    if (hasAnySource(src) && !hasAnySource(src0)) await progress(2, 'done')
  }
  // Belum ada sumber sama sekali: cari halaman kreator di situs lain lewat nama penggunanya.
  let probed = false
  if (!hasAnySource(src) && opts.text === undefined && isValidHandle(handleName) && Date.now() < deadline - 12_000) {
    const urls = await probeByHandle(handleName, xdiag, t0 + 22_000, video)
    if (urls.length > 0) {
      probed = true
      src = await expandFromVideo(src, { links: urls, presets: [], texts: [], fromComments: false }, xdiag, t0 + 27_000)
      if (hasAnySource(src)) await progress(2, 'done')
    }
  }
  const diag = [...src0.diag, ...xdiag]
  const platform = opts.text !== undefined ? 'link' : video ? platformOf(video.url) : 'tiktok'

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
    waGroupUrl: src.waGroupUrl,
    instagramUrl: src.instagramUrl,
    links: src.links,
    extra: src.extra.filter((l) => !(src.channelUrl && findChannel(l) === src.channelUrl)),
    checked: src.checked,
    diag,
    video,
    status,
    sources: [
      ...(src.channelUrl ? (['whatsapp'] as const) : []),
      ...(src.telegram.length > 0 ? (['telegram'] as const) : []),
      ...(src.youtube.length > 0 ? (['youtube'] as const) : []),
      ...(src.instagramPages.length > 0 ? (['instagram'] as const) : []),
      ...(src.pages.length > 0 ? (['web'] as const) : []),
      ...(vseeds.fromComments ? (['comment'] as const) : []),
    ],
    presets: [],
    deadPresets: 0,
    unmatchedPresets: [],
  }

  const finish = (ttl: number): TraceResult => {
    result.failure = pickFailure(result, src)
    resultCache.set(rkey, result, result.presets.length > 0 ? 30 * MIN : ttl)
    return result
  }

  // 03 · Pencocokan video. Semua sumber milik kreator dibaca bersamaan (WhatsApp, Telegram, YouTube, website),
  // lalu postingan terbaik dari semuanya yang dipakai.
  let matchedPost: ChannelPost | undefined
  const creatorPosts: ChannelPost[] = []
  let failTtl = 10 * MIN // lama hasil gagal di-cache; dipendekkan kalau saluran baru menunggu worker
  await progress(3, video ? 'run' : 'skip')
  const canRead = src.profile === 'ok' || src.via === 'caption' || hasAnySource(src)
  const read: ReadAll =
    canRead && Date.now() < deadline - 4500
      ? await readAllSources(src, handleName, video, deadline, diag, video ? 60 : 10, platform === 'tiktok')
      : { posts: [], counts: {}, urls: {}, pending: false }
  if (read.pending) failTtl = MIN
  if (read.counts.youtube && !result.sources.includes('youtube')) result.sources.push('youtube')
  if (read.counts.instagram && !result.sources.includes('instagram')) result.sources.push('instagram')
  const posts = read.posts
  const sourceOf = (kind: SourceKind): NonNullable<TraceResult['postsSource']> => ({
    kind,
    url: read.urls[kind] ?? '',
    count: read.counts[kind] ?? 0,
  })
  const firstKind = (Object.keys(read.counts) as SourceKind[])[0]
  if (firstKind) result.postsSource = sourceOf(firstKind)

  if (video) {
    if (posts.length === 0) {
      status.posts = hasAnySource(src) ? 'inaccessible' : 'none'
      diag.push('Postingan: tidak ada sumber yang bisa dibaca')
      await progress(3, 'fail')
    } else {
      status.posts = 'read'
      const enriched = await enrichPosts(posts, Math.min(6000, deadline - Date.now() - 4000), diag)
      const outcome: MatchOutcome = await matchPosts(video, enriched, {
        deadline: deadline - 500,
        trust: probed ? 0.8 : src.channelUrl && read.counts.whatsapp ? 1 : 0.9,
      })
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
        result.postsSource = sourceOf(b.post.source === 'stored' ? 'whatsapp' : b.post.source)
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
    // Penelusuran manual: tanpa video, postingan terbaru dibaca hanya untuk mencari link preset kreator.
    creatorPosts.push(...posts)
    status.posts = creatorPosts.length > 0 ? 'read' : hasAnySource(src) ? 'inaccessible' : 'none'
  }

  // Link preset yang ditulis kreator sendiri di komentar / deskripsi VIDEO INI: bukti paling kuat.
  if (video && !matchedPost && vseeds.presets.length > 0) {
    const text = [video.caption ?? '', ...vseeds.texts].join('\n')
    matchedPost = { id: `comment:${vkey}`, source: 'comment', url: video.url, text, links: vseeds.links }
    status.posts = 'read'
    status.match = 'matched'
    result.postsSource = { kind: 'comment', url: video.url, count: vseeds.texts.length }
    result.match = {
      level: 'exact',
      score: 1,
      ambiguous: false,
      postUrl: video.url,
      postText: snippet(text, 140),
      source: 'comment',
      signals: ['link preset ada di komentar / deskripsi kreator pada video ini'],
    }
    await progress(3, 'done')
  }

  // 04 · Penemuan preset
  await progress(4, 'run')
  const cands: { url: string; origin: PresetCandidate['origin']; via?: string }[] = []
  if (matchedPost) {
    const found = extractPresetUrls(matchedPost)
    for (const u of found.preset) cands.push({ url: u, origin: 'post', via: matchedPost.source === 'comment' ? VIA_SOURCE.comment : 'postingan yang cocok di ' + (VIA_SOURCE[matchedPost.source] ?? matchedPost.source) })
    for (const u of vseeds.presets) cands.push({ url: u, origin: 'post', via: VIA_SOURCE.comment })
    // Preset tidak ada di postingan yang cocok: kreator sering menaruhnya di postingan terpisah
    // pada saluran yang sama (beberapa jam sesudah video). Cari di situ dulu.
    const mp = matchedPost
    if (cands.length === 0 && mp.postedAt) {
      const t1 = mp.postedAt
      const chan = mp.id.split('/')[0]
      const near = posts
        .filter((p) => p.id.split('/')[0] === chan && p.id !== mp.id && !!p.postedAt && p.postedAt >= t1 - 3_600_000 && p.postedAt <= t1 + 3 * 86_400_000)
        .sort((a, b) => (a.postedAt ?? 0) - (b.postedAt ?? 0))
      for (const p of near) {
        const pr = extractPresetUrls(p).preset
        if (pr.length === 0) continue
        for (const u of pr) cands.push({ url: u, origin: 'post', via: 'postingan lain di saluran yang sama' })
        const jam = Math.round(((p.postedAt ?? t1) - t1) / 3_600_000)
        diag.push('Link preset tidak ada di postingan yang cocok; diambil dari postingan lain di saluran yang sama (' + jam + ' jam dari postingan yang cocok): ' + p.id)
        break
      }
    }
    // Postingan sering hanya menautkan halaman perantara milik kreator (halaman unduhan, website, video YouTube, saluran lain).
    // Tautan itu dibuka terus sampai 2 tingkat, sampai ketemu link preset Alight Motion.
    const hops = [...new Set([...found.other, ...vseeds.links])]
      .filter((l) => {
        const h = hostOf(l)
        return !!h && (!isNoise(l) || !!findChannel(l) || isWaGroup(l)) && !/(^|\.)(drive|docs)\.google\.com$/.test(h)
      })
      .slice(0, 5)
    const hopState: Disc = { links: [], extra: [], pages: [], checked: [], seen: new Set() }
    if (cands.length === 0 && hops.length > 0 && Date.now() < deadline - 5000) {
      await discover(hops, hopState, diag, deadline - 2500, 8)
      const pu = splitLinks(hopState.links.join('\n')).preset
      diag.push(`Penelusuran tautan di postingan: ${hopState.checked.length} halaman dibuka, link preset ditemukan: ${pu.length}`)
      for (const x of pu) cands.push({ url: x, origin: 'post', via: 'halaman tautan perantara (' + hopState.checked.length + ' halaman dibuka)' })
    }
    // Tautan perantara tampil sebagai tombol (supaya pengguna bisa membuka sendiri kalau bot tidak berhasil).
    const notPreset = (x: string) => splitLinks(x).preset.length === 0
    for (const l of [...hops, ...hopState.extra].filter((x) => notPreset(x) && (!isNoise(x) || findChannel(x) || isWaGroup(x))).slice(0, 4).reverse()) {
      if (!result.extra.includes(l)) result.extra.unshift(l)
    }
  } else if (!video) {
    for (const p of creatorPosts.slice(0, 10)) for (const u of extractPresetUrls(p).preset) cands.push({ url: u, origin: 'creator', via: 'postingan terbaru kreator' })
    for (const u of splitLinks(src.links.join('\n')).preset) cands.push({ url: u, origin: 'creator', via: 'bio / halaman kreator' })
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

// Cadangan kalau API pencari video gagal: ambil nama kreator + deskripsi video dari oEmbed publik TikTok.
export async function fetchTikTokOembed(url: string): Promise<VideoInfo | null> {
  // Link pendek (vt/vm) diubah dulu ke link video asli sebelum ditanyakan ke oEmbed.
  let full = url
  if (/^https:\/\/(vt|vm)\.tiktok\.com\/|^https:\/\/(www\.)?tiktok\.com\/t\//i.test(url)) {
    const r = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(3000) }).catch(() => null)
    const loc = r?.headers.get('location')
    if (loc && /^https:\/\/([a-z]+\.)?tiktok\.com\//i.test(loc)) full = loc
  }
  const pg = await fetchPage(`https://www.tiktok.com/oembed?url=${encodeURIComponent(full)}`, isTikTok, {
    ms: 6000,
    accept: 'application/json',
  })
  if (!pg.text) return null
  try {
    const j = JSON.parse(pg.text) as Record<string, unknown>
    const str = (k: string) => (typeof j[k] === 'string' && (j[k] as string).trim() ? (j[k] as string).trim() : undefined)
    const author = (str('author_unique_id') ?? str('author_url')?.split('@').pop())?.replace(/^@+/, '')
    if (!author || !isValidHandle(author)) return null
    const id = (str('html') ?? '').match(/data-video-id="(\d{10,25})"/)?.[1] ?? videoIdFromUrl(full)
    return { url, id, author, caption: str('title'), coverUrl: str('thumbnail_url') }
  } catch {
    return null
  }
}
