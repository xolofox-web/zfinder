// lib/trace.ts
// Penelusuran sumber preset lewat profil kreator (dipakai kalau video tidak mencantumkan preset,
// atau langsung lewat /telusuri @username):
//   01 Profil TikTok      -> baca bio / tautan bio kreator
//   02 Saluran WhatsApp   -> cari tautan Saluran WhatsApp (langsung, lewat link pendek, atau halaman link-in-bio)
//   03 Penemuan preset    -> baca halaman publik saluran, kumpulkan link yang tampil
//
// Hanya membaca halaman PUBLIK. Tidak login, tidak memakai akun, tidak menembus akses terbatas.
// Link yang terkumpul disaring menjadi link preset Alight Motion oleh pemanggil (splitLinks).
//
// Catatan penting:
// - TikTok sering memblokir permintaan dari server (IP datacenter). Karena itu profil dibaca
//   dengan beberapa cara berurutan: (a) halaman TikTok langsung, (b) layanan TikWM,
//   (c) pembaca halaman r.jina.ai. Cara pertama yang berhasil dipakai.
// - Isi POSTINGAN Saluran WhatsApp tidak tampil di halaman publik (hanya di aplikasi WhatsApp).
//   Yang bisa dibaca otomatis hanya nama dan deskripsi saluran.
import { escapeHtml } from '@/lib/telegram'

export type StepState = 'wait' | 'run' | 'done' | 'fail' | 'skip'
export type TraceProgress = (step: 1 | 2 | 3, state: StepState) => void | Promise<void>

export type TraceResult = {
  profile: 'ok' | 'unreadable' // profil TikTok bisa dibaca atau tidak
  via?: 'tiktok' | 'tikwm' | 'reader' // cara membaca profil yang berhasil
  bio?: string
  bioLink?: string // tautan di bio (sudah berskema https://)
  channelUrl?: string // Saluran WhatsApp (sudah dinormalkan)
  channelName?: string
  links: string[] // semua link yang terbaca (untuk dicari link preset-nya)
  extra: string[] // link lain milik kreator yang layak ditampilkan ke pengguna
  checked: { url: string; ok: boolean }[] // halaman yang dibuka saat penelusuran, dan apakah berhasil dibuka
  diag: string[] // catatan teknis tiap langkah (untuk admin / debugging)
}

// ---------- teks penjelasan (/alur) ----------

export const TRACE_INFO_TEXT = `🧭 <b>ALUR PENELUSURAN PRESET ALIGHT MOTION</b>

<b>01 · PENELUSURAN PROFIL TIKTOK</b>
<blockquote>Sistem menelusuri profil TikTok yang menjadi sumber pencarian dan memeriksa informasi kreator, terutama tautan di bagian bio.

Tujuannya mengetahui apakah kreator menyediakan tautan ke platform lain, komunitas, atau sumber pembagian preset.</blockquote>

<b>02 · PENELUSURAN SALURAN WHATSAPP</b>
<blockquote>Setelah menemukan tautan di bio, sistem mencari tautan yang mengarah ke Saluran WhatsApp, lalu menelusuri informasi saluran yang tersedia: deskripsi dan konten yang berpotensi memuat info preset.

Tahap ini mempersempit sumber pencarian agar terarah pada konten yang dibagikan kreator.</blockquote>

<b>03 · PENEMUAN PRESET ALIGHT MOTION</b>
<blockquote>Sistem memeriksa informasi yang dibagikan: deskripsi, keterangan tautan, dan link preset yang mungkin disertakan kreator.

Jika tautan preset ditemukan, sistem mengambil dan menyajikannya agar lebih mudah diakses.</blockquote>

<b>LANGSUNG KE PROFIL</b>
Mau melewati pencarian video? Kirim <code>/telusuri @username</code> atau tempel link profil TikTok kreatornya.

<b>HASIL AKHIR</b>
Setelah semua tahap selesai, ZFinder menampilkan hasil berdasarkan tautan yang berhasil ditemukan.

<i>Catatan: keberhasilan bergantung pada ketersediaan tautan di bio TikTok, akses ke Saluran WhatsApp, dan apakah kreator benar-benar membagikan link preset. Isi postingan Saluran WhatsApp hanya bisa dibuka lewat aplikasi WhatsApp.</i>

<b>ZFinder — Preset Finder</b>
<i>Simple Search. Smart Discovery. Easy Access.</i>`

// ---------- tampilan progres ----------

const ICON: Record<StepState, string> = { wait: '⬜', run: '⏳', done: '✅', fail: '❌', skip: '➖' }

export function renderTraceProgress(handleName: string, s: StepState[], manual = false): string {
  return (
    '🧭 <b>Menelusuri sumber preset</b>\n' +
    (manual
      ? `ZFinder menelusuri profil <b>@${escapeHtml(handleName)}</b> langsung.\n\n`
      : `Video tidak mencantumkan preset, jadi ZFinder menelusuri profil <b>@${escapeHtml(handleName)}</b>.\n\n`) +
    `${ICON[s[0]]} 01 · Profil TikTok\n` +
    `${ICON[s[1]]} 02 · Saluran WhatsApp\n` +
    `${ICON[s[2]]} 03 · Penemuan preset`
  )
}

// ---------- host yang dikenal ----------

const UA =
  'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Mobile Safari/537.36'

const isTikTok = (h: string) => h === 'tiktok.com' || h.endsWith('.tiktok.com')
const isWhatsApp = (h: string) => h === 'whatsapp.com' || h === 'www.whatsapp.com'
const isTikWM = (h: string) => h === 'tikwm.com' || h === 'www.tikwm.com'
const isReader = (h: string) => h === 'r.jina.ai'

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

// Cegah permintaan ke alamat internal / bukan situs publik.
function isPublicHost(h: string): boolean {
  if (!h.includes('.')) return false
  if (h === 'localhost' || /\.(local|localhost|internal|lan|home)$/.test(h)) return false
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(h) || h.includes(':') || h.startsWith('[')) return false
  return true
}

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
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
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

// Channel Telegram publik punya pratinjau web berisi postingannya: t.me/nama -> t.me/s/nama
function telegramPreview(url: string): string | null {
  try {
    const u = new URL(url)
    if (u.hostname.toLowerCase() !== 't.me') return null
    const name = u.pathname.split('/').filter(Boolean)[0]
    if (!name || name === 's' || name.startsWith('+') || name === 'joinchat') return null
    return `https://t.me/s/${name}`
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

// ---------- alur utama ----------

export async function traceCreatorSource(
  handleName: string,
  progress: TraceProgress = () => undefined
): Promise<TraceResult> {
  const diag: string[] = []
  const links: string[] = []
  const extra: string[] = []
  // Batas total (webhook Vercel dibatasi 60 dtk, sebagian sudah terpakai untuk mencari video).
  const deadline = Date.now() + 30_000
  const add = (more: string[]) => more.forEach((l) => !links.includes(l) && links.push(l))
  const addExtra = (more: string[], skip?: string) =>
    more.forEach((l) => {
      if (l === skip || isNoise(l) || isHub(hostOf(l)) || extra.includes(l) || extra.length >= 8) return
      extra.push(l)
    })

  // 01 · Profil TikTok
  await progress(1, 'run')
  const prof = isValidHandle(handleName) ? await readProfile(handleName, diag, deadline) : null
  if (!isValidHandle(handleName)) diag.push('Nama pengguna tidak valid')
  if (!prof) {
    await progress(1, 'fail')
    await progress(2, 'skip')
    await progress(3, 'skip')
    return { profile: 'unreadable', links, extra, checked: [], diag }
  }
  await progress(1, 'done')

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
    if (prof.via === 'reader' && !(isHub(hostOf(l)) || isShort(hostOf(l)) || findChannel(l))) continue
    seeds.push(l)
  }
  add(seeds)
  if (prof.via !== 'reader') addExtra(fromText, bioLink)

  let channelUrl = findChannel(`${bioLink ?? ''} ${bio ?? ''}`)

  // Buka tautan di profil (apa pun hostnya, hanya https & situs publik), cari tautan Saluran WhatsApp,
  // dan kumpulkan semua link di dalamnya. Dari tiap halaman, tautan yang tampak relevan (link pendek,
  // link-in-bio, atau yang bertuliskan saluran / WhatsApp / preset) dibuka satu tingkat lagi.
  const checked: { url: string; ok: boolean }[] = []
  const seen = new Set<string>()
  const queue: { url: string; depth: number }[] = seeds.map((url) => ({ url, depth: 0 }))
  let opened = 0
  while (queue.length > 0 && !channelUrl && opened < 6) {
    if (Date.now() > deadline) {
      diag.push('Waktu penelusuran habis sebelum semua tautan diperiksa')
      break
    }
    const item = queue.shift()!
    let url = item.url
    let host = hostOf(url)
    if (!host || seen.has(url)) continue
    seen.add(url)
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
        channelUrl = ch
        break
      }
      if (seen.has(url) || isNoCrawl(host)) {
        addExtra([url], bioLink)
        continue
      }
      seen.add(url)
    }

    // Buka halamannya (channel Telegram publik lewat pratinjau webnya).
    const target = telegramPreview(url) ?? url
    const pg = await fetchPage(target, () => true)
    opened++
    checked.push({ url, ok: !!pg.text })
    diag.push(`Buka ${host}: ${pg.text ? 'OK' : `gagal (${pg.note})`}`)
    addExtra([url], bioLink)
    if (!pg.text) continue

    const found = [...new Set([...collectLinks(pg.text), ...pageLinks(pg.text, target)])]
    add(found)
    addExtra(found, bioLink)
    const ch = findChannel(pg.text)
    if (ch) {
      channelUrl = ch
      break
    }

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

  if (!channelUrl) {
    diag.push('Saluran WhatsApp: tidak ditemukan di bio / link-in-bio')
    await progress(2, 'fail')
    await progress(3, 'skip')
    return { profile: 'ok', via: prof.via, bio, bioLink, links, extra, checked, diag }
  }
  diag.push(`Saluran WhatsApp: ${channelUrl}`)
  await progress(2, 'done')

  // 03 · Penemuan preset (baca halaman publik saluran: nama + deskripsi)
  await progress(3, 'run')
  const page = await fetchPage(channelUrl, isWhatsApp)
  if (!page.text) {
    diag.push(`Halaman saluran: gagal (${page.note})`)
    await progress(3, 'fail')
    return { profile: 'ok', via: prof.via, bio, bioLink, channelUrl, links, extra, checked, diag }
  }
  const channelName = metaContent(page.text, 'og:title')
  const desc = metaContent(page.text, 'og:description')
  diag.push(`Halaman saluran: OK · nama: ${channelName ?? '-'} · deskripsi: ${desc ? 'ada' : 'kosong'}`)
  const descLinks = collectLinks(desc ?? '')
  add(collectLinks(`${desc ?? ''} ${page.text}`))
  addExtra(descLinks, bioLink)
  await progress(3, 'done')

  return { profile: 'ok', via: prof.via, bio, bioLink, channelUrl, channelName, links, extra, checked, diag }
}
