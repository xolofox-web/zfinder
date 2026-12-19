// lib/trace-match.ts
// Pencocokan video TikTok dengan postingan saluran kreator + pemilihan URL preset.
//
// Modul ini murni logika penilaian (tanpa akses ke TikTok / WhatsApp). Satu-satunya akses jaringan
// adalah mengunduh gambar thumbnail (https, host publik) untuk perbandingan visual.
//
// Prinsip: akurasi di atas jumlah. Kecocokan ditentukan skor gabungan beberapa sinyal, dan
// kesamaan audio SAJA tidak pernah cukup (banyak video memakai lagu yang sama).
import { splitLinks } from '@/lib/preset-health'

// ---------- tipe ----------

export type VideoInfo = {
  url: string
  id?: string
  author?: string
  caption?: string
  musicTitle?: string
  coverUrl?: string
  createdAt?: number // epoch ms
}

export type ChannelPost = {
  id: string // unik per sumber, mis. "namachannel/123"
  source: 'telegram' | 'whatsapp' | 'stored' | 'youtube' | 'web' | 'instagram' | 'comment'
  url?: string
  text: string
  links: string[] // tautan yang tertulis pada postingan ini saja
  thumbUrl?: string
  thumbHash?: string // dHash 64-bit (16 hex) yang sudah dihitung sumbernya; dipakai kalau tidak ada thumbUrl
  postedAt?: number // epoch ms
  hasVideo?: boolean
}

export type SignalName = 'exact' | 'visual' | 'caption' | 'audio' | 'context'
export type Signal = { name: SignalName; score: number; note: string; shared?: number }

export type MatchLevel = 'exact' | 'confident' | 'possible' | 'none'

export type MatchResult = {
  post: ChannelPost
  score: number // 0..1
  level: MatchLevel
  signals: Signal[]
}

export type MatchOutcome = {
  best?: MatchResult // hanya terisi kalau level bukan 'none'
  ranked: MatchResult[] // 3 teratas (untuk diagnosa)
  level: MatchLevel
  ambiguous: boolean
  visualUsed: boolean
  postsChecked: number
}

// ---------- utilitas jaringan bersama (dipakai juga oleh trace.ts) ----------

export const UA =
  'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Mobile Safari/537.36'

// Cegah permintaan ke alamat internal / bukan situs publik.
export function isPublicHost(h: string): boolean {
  if (!h.includes('.')) return false
  if (h === 'localhost' || /\.(local|localhost|internal|lan|home)$/.test(h)) return false
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(h) || h.includes(':') || h.startsWith('[')) return false
  return true
}

// ---------- identitas video ----------

export function videoIdFromUrl(url: string): string | undefined {
  const m = url.match(/\/(?:video|photo)\/(\d{10,25})/)
  return m ? m[1] : undefined
}

function pickStr(o: Record<string, unknown>, keys: string[]): string | undefined {
  for (const k of keys) {
    const v = o[k]
    if (typeof v === 'string' && v.trim()) return v.trim()
    if (typeof v === 'number' && Number.isFinite(v)) return String(v)
  }
  return undefined
}

// Bentuk data video dari API ZFinder bisa berbeda-beda: baca longgar.
export function videoInfoFromApi(video: Record<string, unknown>, url: string): VideoInfo {
  const t = pickStr(video, ['createTime', 'create_time', 'createdAt', 'created_at'])
  let createdAt: number | undefined
  if (t && /^\d+$/.test(t)) {
    const n = Number(t)
    createdAt = n < 1e11 ? n * 1000 : n
  }
  return {
    url,
    id: videoIdFromUrl(url) ?? pickStr(video, ['id', 'videoId', 'video_id', 'aweme_id']),
    author: pickStr(video, ['author', 'username', 'uniqueId'])?.replace(/^@+/, ''),
    caption: pickStr(video, ['desc', 'description', 'caption', 'text', 'title']),
    musicTitle: pickStr(video, ['musicTitle', 'music_title', 'music']),
    coverUrl: pickStr(video, ['cover', 'coverUrl', 'originCover', 'thumbnail', 'thumb', 'image']),
    createdAt,
  }
}

// ---------- normalisasi teks ----------

// Kata yang hampir selalu ada di postingan preset (tidak membedakan satu video dari yang lain).
const STOP = new Set(
  (
    'dan yang di ke dari untuk dengan ini itu aku kamu ya nih ga gak tidak the an and of to in is on for with my ' +
    'your it this that you at be are was pls please link preset presets alight motion am xml download free gratis ' +
    'fyp fypp foryou foryoupage viral capcut edit editing tutorial shorts reels tiktok video'
  ).split(' ')
)

export function tokens(s: string): string[] {
  return s
    .normalize('NFKD')
    .toLowerCase()
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 2 && !STOP.has(w) && !/^\d{1,2}$/.test(w))
}

function trigrams(s: string): Set<string> {
  const p = ` ${s} `
  const out = new Set<string>()
  if (p.length < 3) return out
  for (let i = 0; i <= p.length - 3; i++) out.add(p.slice(i, i + 3))
  return out
}

function dice(a: string, b: string): number {
  const A = trigrams(a)
  const B = trigrams(b)
  if (A.size === 0 || B.size === 0) return 0
  let inter = 0
  for (const g of A) if (B.has(g)) inter++
  return (2 * inter) / (A.size + B.size)
}

// Kesamaan dua teks (0..1) + jumlah kata bermakna yang sama. null = salah satu teks tidak punya kata bermakna.
export function textSimilarity(a: string, b: string): { score: number; shared: number } | null {
  const ta = new Set(tokens(a))
  const tb = new Set(tokens(b))
  if (ta.size === 0 || tb.size === 0) return null
  let inter = 0
  for (const w of ta) if (tb.has(w)) inter++
  const min = Math.min(ta.size, tb.size)
  const union = ta.size + tb.size - inter
  // Teks yang sangat pendek (1-3 kata) gampang "kebetulan sama": bobot containment diturunkan.
  const contain = (inter / min) * Math.min(1, min / 4)
  const jac = inter / union
  const dc = dice([...ta].join(' '), [...tb].join(' '))
  return { score: Math.min(1, 0.5 * contain + 0.25 * jac + 0.25 * dc), shared: inter }
}

const GENERIC_AUDIO = /original (sound|audio)|suara asli|som original|sonido original|son original|âm thanh gốc|オリジナル/i

// Berapa bagian judul audio yang muncul di teks postingan. null = judul kosong / audio generik.
export function audioSimilarity(music: string | undefined, postText: string): number | null {
  if (!music || GENERIC_AUDIO.test(music)) return null
  const tm = tokens(music)
  if (tm.length === 0) return null
  const tp = new Set(tokens(postText))
  return tm.filter((w) => tp.has(w)).length / tm.length
}

const GENERIC_TAGS = new Set(['fyp', 'fypシ', 'foryou', 'foryoupage', 'viral', 'capcut', 'alightmotion', 'am', 'preset', 'xyzbca', 'fypage'])

export function hashtagsOf(s: string): Set<string> {
  const out = new Set<string>()
  for (const m of s.toLowerCase().matchAll(/#([\p{L}\p{N}_]{2,})/gu)) if (!GENERIC_TAGS.has(m[1])) out.add(m[1])
  return out
}

// Jarak waktu antara video TikTok dan postingan. Postingan yang terbit jauh SEBELUM video tidak masuk akal.
export function dateProximity(videoAt?: number, postAt?: number): number | null {
  if (!videoAt || !postAt) return null
  const days = (postAt - videoAt) / 86_400_000
  if (days < -2) return 0
  const d = Math.abs(days)
  if (d <= 1) return 1
  if (d <= 3) return 0.7
  if (d <= 14) return 0.4
  if (d <= 60) return 0.15
  return 0
}

// ---------- tautan ----------

const TRACKING = /^(utm_|fbclid$|gclid$|igshid$|si$|ref$|ref_src$)/i

// Bentuk baku sebuah URL untuk membandingkan / menghapus duplikat.
export function canonicalUrl(raw: string): string {
  try {
    const u = new URL(raw.trim())
    u.hash = ''
    for (const k of [...u.searchParams.keys()]) if (TRACKING.test(k)) u.searchParams.delete(k)
    u.hostname = u.hostname.toLowerCase().replace(/^www\./, '')
    let s = u.toString()
    if (s.endsWith('/')) s = s.slice(0, -1)
    return s
  } catch {
    return raw.trim()
  }
}

// Link preset Alight Motion dari SATU postingan (format dikenali oleh splitLinks yang sudah ada),
// urut sesuai kemunculan, tanpa duplikat. Link lain dikembalikan terpisah.
export function extractPresetUrls(post: ChannelPost): { preset: string[]; other: string[] } {
  const { preset, other } = splitLinks([post.text, ...post.links].join('\n'))
  const seen = new Set<string>()
  const dedupe = (list: string[]) =>
    list.filter((u) => {
      const c = canonicalUrl(u)
      if (seen.has(c)) return false
      seen.add(c)
      return true
    })
  return { preset: dedupe(preset), other: dedupe(other) }
}

export function snippet(s: string, n = 120): string {
  const t = s.replace(/\s+/g, ' ').trim()
  return t.length > n ? t.slice(0, n - 1) + '…' : t
}

// ---------- perbandingan visual (dHash) ----------

async function fetchImage(url: string, ms: number): Promise<Buffer | null> {
  let current = url
  for (let hop = 0; hop < 3; hop++) {
    let u: URL
    try {
      u = new URL(current)
    } catch {
      return null
    }
    if (u.protocol !== 'https:' || !isPublicHost(u.hostname.toLowerCase())) return null
    try {
      const res = await fetch(u.toString(), {
        headers: { 'User-Agent': UA, Accept: 'image/*' },
        redirect: 'manual',
        signal: AbortSignal.timeout(ms),
        cache: 'no-store',
      })
      if (res.status >= 300 && res.status < 400) {
        res.body?.cancel().catch(() => undefined)
        const loc = res.headers.get('location')
        if (!loc) return null
        current = new URL(loc, u).toString()
        continue
      }
      const ct = res.headers.get('content-type') || ''
      const len = Number(res.headers.get('content-length') || 0)
      if (!res.ok || (ct && !/^image\//i.test(ct)) || len > 3_000_000) {
        res.body?.cancel().catch(() => undefined)
        return null
      }
      const buf = Buffer.from(await res.arrayBuffer())
      return buf.length > 3_000_000 ? null : buf
    } catch {
      return null
    }
  }
  return null
}

// "sharp" dimuat belakangan: kalau tidak tersedia, perbandingan visual dilewati (sinyal lain tetap jalan).
type SharpFn = (input: Buffer, opts?: Record<string, unknown>) => {
  greyscale(): { resize(w: number, h: number, o: Record<string, unknown>): { raw(): { toBuffer(): Promise<Buffer> } } }
}
let sharpP: Promise<SharpFn | null> | undefined
function loadSharp(): Promise<SharpFn | null> {
  sharpP ??= import('sharp')
    .then((m) => ((m as unknown as { default?: SharpFn }).default ?? (m as unknown as SharpFn)))
    .catch(() => null)
  return sharpP
}

// Sidik gambar 64-bit (difference hash) sebagai 16 karakter hex.
export async function imageHash(url: string, ms = 3500): Promise<string | null> {
  const [buf, sharp] = await Promise.all([fetchImage(url, ms), loadSharp()])
  if (!buf || !sharp) return null
  try {
    const px = await sharp(buf, { failOn: 'none' }).greyscale().resize(9, 8, { fit: 'fill' }).raw().toBuffer()
    if (px.length < 72) return null
    let bits = ''
    for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) bits += px[y * 9 + x] > px[y * 9 + x + 1] ? '1' : '0'
    let hex = ''
    for (let i = 0; i < 64; i += 4) hex += parseInt(bits.slice(i, i + 4), 2).toString(16)
    return hex
  } catch {
    return null
  }
}

export function hashDistance(a: string, b: string): number {
  let d = 0
  for (let i = 0; i < 16; i++) {
    let x = parseInt(a[i], 16) ^ parseInt(b[i], 16)
    while (x) {
      d += x & 1
      x >>= 1
    }
  }
  return d
}

// Jarak 0-6 bit dianggap sama persis; 26+ dianggap beda.
export const visualScore = (d: number) => (d <= 6 ? 1 : d >= 26 ? 0 : (26 - d) / 20)

// ---------- penilaian ----------

const W = { visual: 0.4, caption: 0.35, audio: 0.1, context: 0.15 } as const
export const THRESHOLD = { confident: 0.72, possible: 0.5 }

function exactSignal(video: VideoInfo, post: ChannelPost): Signal | null {
  const hay = `${post.text}\n${post.links.join('\n')}`
  if (video.id && video.id.length >= 10 && hay.includes(video.id)) {
    return { name: 'exact', score: 1, note: 'ID video TikTok tertulis di postingan' }
  }
  return null
}

function baseSignals(video: VideoInfo, post: ChannelPost): Signal[] {
  const out: Signal[] = []
  const ex = exactSignal(video, post)
  if (ex) out.push(ex)

  if (video.caption) {
    const c = textSimilarity(video.caption, post.text)
    if (c) out.push({ name: 'caption', score: c.score, shared: c.shared, note: `kesamaan caption ${Math.round(c.score * 100)}% (${c.shared} kata sama)` })
  }

  const a = audioSimilarity(video.musicTitle, post.text)
  if (a !== null) out.push({ name: 'audio', score: a, note: `judul audio ${a >= 0.99 ? 'tertulis' : 'sebagian tertulis'} di postingan` })

  // Konteks: tanggal, hashtag, dan sebutan username kreator.
  const parts: number[] = []
  const notes: string[] = []
  const dp = dateProximity(video.createdAt, post.postedAt)
  if (dp !== null) {
    parts.push(dp)
    notes.push(`selisih waktu ${dp >= 0.7 ? 'dekat' : dp > 0 ? 'cukup jauh' : 'tidak wajar'}`)
  }
  const ha = hashtagsOf(video.caption ?? '')
  const hb = hashtagsOf(post.text)
  if (ha.size > 0 && hb.size > 0) {
    let i = 0
    for (const t of ha) if (hb.has(t)) i++
    const j = i / (ha.size + hb.size - i)
    parts.push(j)
    notes.push(`hashtag sama ${i}`)
  }
  if (video.author && new RegExp(`@?${video.author.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(post.text)) {
    parts.push(1)
    notes.push('menyebut username kreator')
  }
  if (parts.length > 0) {
    out.push({ name: 'context', score: parts.reduce((s, x) => s + x, 0) / parts.length, note: notes.join(', ') })
  }
  return out
}

function combine(signals: Signal[], trust: number): { score: number; level: MatchLevel } {
  if (signals.some((s) => s.name === 'exact')) return { score: 1, level: 'exact' }
  let sumW = 0
  let sum = 0
  for (const s of signals) {
    if (s.name === 'exact') continue
    sumW += W[s.name]
    sum += W[s.name] * s.score
  }
  if (sumW === 0) return { score: 0, level: 'none' }
  // Makin sedikit sinyal yang tersedia, makin dikurangi (satu sinyal saja tidak boleh jadi "pasti").
  const score = (sum / sumW) * (0.6 + 0.4 * sumW) * trust
  const cap = signals.find((s) => s.name === 'caption')
  const vis = signals.find((s) => s.name === 'visual')
  const strong = !!((vis && vis.score >= 0.85) || (cap && cap.score >= 0.6 && (cap.shared ?? 0) >= 2))
  let level: MatchLevel = 'none'
  // "Pasti" butuh minimal dua jenis bukti yang saling menguatkan; satu jenis saja paling tinggi "kemungkinan".
  const kinds = signals.filter((s) => s.name !== 'exact').length
  if (score >= THRESHOLD.confident && strong && kinds >= 2) level = 'confident'
  else if (score >= THRESHOLD.possible && (strong || score >= 0.6)) level = 'possible'
  // Audio saja (tanpa sinyal kuat) tidak pernah cukup.
  if (level !== 'none' && !strong) {
    const onlyAudio = signals.every((s) => s.name === 'audio' || s.name === 'context')
    if (onlyAudio) level = 'none'
  }
  return { score, level }
}

export type MatchOpts = {
  deadline: number // epoch ms, batas akhir proses (termasuk unduh gambar)
  trust?: number // 1 = saluran terhubung langsung dari bio kreator; <1 = sumber tidak langsung
  maxVisual?: number
}

export async function matchPosts(video: VideoInfo, posts: ChannelPost[], o: MatchOpts): Promise<MatchOutcome> {
  const trust = o.trust ?? 1
  const rows = posts.map((post) => {
    const signals = baseSignals(video, post)
    return { post, signals, ...combine(signals, trust) }
  })

  // Perbandingan visual hanya untuk kandidat teratas (hemat waktu & bandwidth).
  let visualUsed = false
  const remaining = o.deadline - Date.now()
  if (video.coverUrl && remaining > 3500) {
    const cands = rows
      .filter((r) => (r.post.thumbUrl || r.post.thumbHash) && r.level !== 'exact')
      .sort((a, b) => b.score - a.score)
      .slice(0, o.maxVisual ?? 5)
    if (cands.length > 0) {
      const ms = Math.min(3500, remaining - 500)
      const [vh, hs] = await Promise.all([
        imageHash(video.coverUrl, ms),
        Promise.all(
          cands.map((c) =>
            c.post.thumbHash ? Promise.resolve(c.post.thumbHash) : c.post.thumbUrl ? imageHash(c.post.thumbUrl, ms) : Promise.resolve(null)
          )
        ),
      ])
      if (vh) {
        cands.forEach((c, i) => {
          const h = hs[i]
          if (!h) return
          const d = hashDistance(vh, h)
          const s = visualScore(d)
          visualUsed = true
          c.signals.push({ name: 'visual', score: s, note: `kemiripan visual ${Math.round(s * 100)}% (selisih ${d}/64)` })
          Object.assign(c, combine(c.signals, trust))
        })
      }
    }
  }

  const ranked: MatchResult[] = rows
    .map((r) => ({ post: r.post, score: r.score, level: r.level, signals: r.signals }))
    .sort((a, b) => b.score - a.score)

  let best = ranked[0] && ranked[0].level !== 'none' ? ranked[0] : undefined
  let ambiguous = false
  if (best && best.level !== 'exact') {
    const second = ranked[1]
    if (second && second.level !== 'none' && second.score >= best.score - 0.06) {
      const a = new Set(extractPresetUrls(best.post).preset.map(canonicalUrl))
      const b = extractPresetUrls(second.post).preset.map(canonicalUrl)
      // Dua postingan mirip dengan link preset BERBEDA: tidak bisa dipastikan mana yang benar.
      if (b.some((u) => !a.has(u))) {
        ambiguous = true
        if (best.level === 'confident') best = { ...best, level: 'possible' }
      }
    }
  }
  return { best, ranked: ranked.slice(0, 3), level: best?.level ?? 'none', ambiguous, visualUsed, postsChecked: posts.length }
}
