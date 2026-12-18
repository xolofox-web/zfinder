// lib/trace.ts
// Penelusuran sumber preset lewat profil kreator (dipakai kalau video tidak mencantumkan preset):
//   01 Profil TikTok      -> baca bio / tautan bio kreator
//   02 Saluran WhatsApp   -> cari tautan Saluran WhatsApp (langsung, atau lewat halaman link-in-bio)
//   03 Penemuan preset    -> baca halaman publik saluran, kumpulkan link yang tampil
//
// Hanya membaca halaman PUBLIK. Tidak login, tidak memakai akun, tidak menembus akses terbatas.
// Link yang terkumpul disaring menjadi link preset Alight Motion oleh pemanggil (splitLinks).
// Keberhasilan bergantung pada: ada tautan di bio, saluran bisa dibuka publik, dan kreator
// memang membagikan link preset.
import { escapeHtml } from '@/lib/telegram'

export type StepState = 'wait' | 'run' | 'done' | 'fail' | 'skip'
export type TraceProgress = (step: 1 | 2 | 3, state: StepState) => void | Promise<void>

export type TraceResult = {
  profile: 'ok' | 'unreadable' // profil TikTok bisa dibaca atau tidak
  bioLink?: string
  channelUrl?: string // Saluran WhatsApp (sudah dinormalkan)
  channelName?: string
  links: string[] // semua link yang terbaca dari halaman link-in-bio / saluran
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

<b>HASIL AKHIR</b>
Setelah semua tahap selesai, ZFinder menampilkan hasil berdasarkan tautan yang berhasil ditemukan.

<i>Catatan: keberhasilan bergantung pada ketersediaan tautan di bio TikTok, akses ke Saluran WhatsApp, dan apakah kreator benar-benar membagikan link preset.</i>

<b>ZFinder — Preset Finder</b>
<i>Simple Search. Smart Discovery. Easy Access.</i>`

// ---------- tampilan progres ----------

const ICON: Record<StepState, string> = { wait: '⬜', run: '⏳', done: '✅', fail: '❌', skip: '➖' }

export function renderTraceProgress(handleName: string, s: StepState[]): string {
  return (
    '🧭 <b>Menelusuri sumber preset</b>\n' +
    `Video tidak mencantumkan preset, jadi ZFinder menelusuri profil <b>@${escapeHtml(handleName)}</b>.\n\n` +
    `${ICON[s[0]]} 01 · Profil TikTok\n` +
    `${ICON[s[1]]} 02 · Saluran WhatsApp\n` +
    `${ICON[s[2]]} 03 · Penemuan preset`
  )
}

// ---------- pengambilan halaman (aman: hanya host yang diizinkan) ----------

const UA =
  'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Mobile Safari/537.36'

const isTikTok = (h: string) => h === 'tiktok.com' || h.endsWith('.tiktok.com')
const isWhatsApp = (h: string) => h === 'whatsapp.com' || h === 'www.whatsapp.com'

// Halaman link-in-bio yang umum dipakai kreator. Hanya ini yang boleh dibuka dari tautan bio.
const HUB_HOSTS = [
  'linktr.ee', 'lynk.id', 'bio.link', 'beacons.ai', 'taplink.cc', 'campsite.bio',
  'solo.to', 'linkin.bio', 'carrd.co', 'linkbio.co', 'lnk.bio', 'bio.site', 'withkoji.com',
]
const isHub = (h: string) => HUB_HOSTS.some((d) => h === d || h.endsWith('.' + d))

const MAX_BYTES = 1_500_000

async function fetchText(
  url: string,
  allow: (host: string) => boolean,
  ms = 7000,
  hops = 2
): Promise<string | null> {
  try {
    const u = new URL(url)
    if (u.protocol !== 'https:' || !allow(u.hostname.toLowerCase())) return null
    const res = await fetch(u.toString(), {
      headers: { 'User-Agent': UA, 'Accept-Language': 'id-ID,id;q=0.9,en;q=0.7', Accept: 'text/html,*/*' },
      redirect: 'manual', // redirect diikuti manual, dan hanya ke host yang diizinkan
      signal: AbortSignal.timeout(ms),
      cache: 'no-store',
    })
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get('location')
      if (!loc || hops <= 0) return null
      return fetchText(new URL(loc, u).toString(), allow, ms, hops - 1)
    }
    if (!res.ok) return null
    return (await res.text()).slice(0, MAX_BYTES)
  } catch {
    return null
  }
}

// ---------- pengurai (diekspor supaya mudah dites) ----------

export function isValidHandle(name: string): boolean {
  return /^[A-Za-z0-9._]{2,24}$/.test(name)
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

// Cari tautan Saluran WhatsApp di teks mana pun; hasilnya dinormalkan.
export function findChannel(text: string): string | undefined {
  const m = decodeEntities(text).match(/(?:https?:\/\/)?(?:www\.)?(?:whatsapp\.com|wa\.me)\/channel\/([A-Za-z0-9_-]{10,60})/i)
  return m ? `https://www.whatsapp.com/channel/${m[1]}` : undefined
}

const SKIP_HOSTS = [
  'whatsapp.com', 'whatsapp.net', 'facebook.com', 'fbcdn.net', 'meta.com',
  'w3.org', 'schema.org', 'googleapis.com', 'gstatic.com',
]

// Kumpulkan semua link http(s) dari halaman (tanpa boilerplate), unik, maksimal 60.
export function collectLinks(raw: string): string[] {
  const found = decodeEntities(raw).match(/https?:\/\/[^\s"'<>\\)\]]+/gi) || []
  const out = new Set<string>()
  for (const f of found) {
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

function metaContent(html: string, prop: string): string | undefined {
  const a = html.match(new RegExp(`<meta[^>]+property=["']${prop}["'][^>]+content=["']([^"']*)["']`, 'i'))
  const b = html.match(new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]+property=["']${prop}["']`, 'i'))
  const v = a?.[1] ?? b?.[1]
  return v ? decodeEntities(v).trim() : undefined
}

// ---------- alur utama ----------

export async function traceCreatorSource(handleName: string, progress: TraceProgress = () => undefined): Promise<TraceResult> {
  const links: string[] = []
  const add = (more: string[]) => more.forEach((l) => !links.includes(l) && links.push(l))

  // 01 · Profil TikTok
  await progress(1, 'run')
  const html = isValidHandle(handleName)
    ? await fetchText(`https://www.tiktok.com/@${handleName}`, isTikTok)
    : null
  const prof = html ? parseTikTokProfile(html) : { ok: false as const }
  if (!prof.ok) {
    await progress(1, 'fail')
    await progress(2, 'skip')
    await progress(3, 'skip')
    return { profile: 'unreadable', links }
  }
  await progress(1, 'done')

  // 02 · Saluran WhatsApp
  await progress(2, 'run')
  const bioLink = prof.bioLink
  if (bioLink) add(collectLinks(bioLink))
  if (prof.signature) add(collectLinks(prof.signature))

  let channelUrl = findChannel(`${bioLink ?? ''} ${prof.signature ?? ''}`)

  // Tautan bio bisa berupa halaman link-in-bio (Linktree dst): buka dan cari saluran di dalamnya.
  if (!channelUrl && bioLink) {
    let host = ''
    try {
      host = new URL(bioLink).hostname.toLowerCase()
    } catch {
      /* link bio tidak valid */
    }
    if (host && isHub(host)) {
      const hub = await fetchText(bioLink, isHub)
      if (hub) {
        channelUrl = findChannel(hub)
        add(collectLinks(hub))
      }
    }
  }

  if (!channelUrl) {
    await progress(2, 'fail')
    await progress(3, 'skip')
    return { profile: 'ok', bioLink, links }
  }
  await progress(2, 'done')

  // 03 · Penemuan preset (baca halaman publik saluran)
  await progress(3, 'run')
  const page = await fetchText(channelUrl, isWhatsApp)
  if (!page) {
    await progress(3, 'fail')
    return { profile: 'ok', bioLink, channelUrl, links }
  }
  const channelName = metaContent(page, 'og:title')
  const desc = metaContent(page, 'og:description')
  add(collectLinks(`${desc ?? ''} ${page}`))
  await progress(3, 'done')

  return { profile: 'ok', bioLink, channelUrl, channelName, links }
}
