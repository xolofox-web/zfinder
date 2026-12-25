// lib/zfinder-api.ts
// Klien tipis untuk memanggil API ZFinder sendiri (/api/find dan /api/search).
// Bentuk respons dinormalisasi sama persis seperti di page.tsx, jadi bot dan website
// selalu menampilkan hasil yang konsisten.

export type BotPreset = {
  url: string
  size?: string
  author?: string
  source?: 'Dari pemilik video' | 'Dari komentar'
}

export type BotVideo = {
  author: string
  views?: number | string
  likes?: number | string
  comments?: number | string
  musicTitle?: string
  playUrl?: string // URL file video (hdplay / play) dari backend
  cover?: string // URL gambar cover
}

export type FindResult = { video: BotVideo; presets: BotPreset[] }

export type SearchItem = {
  id: string
  url: string
  title: string
  author: string
  platform: string
}

const API_TIMEOUT_MS = 45_000

async function callApi(base: string, path: string, params: Record<string, string>) {
  const qs = new URLSearchParams(params).toString()
  const res = await fetch(`${base}${path}?${qs}`, {
    cache: 'no-store',
    signal: AbortSignal.timeout(API_TIMEOUT_MS),
  })
  const json = (await res.json().catch(() => null)) as any
  if (!res.ok || !json?.ok) {
    throw new Error(json?.error || `Permintaan ${path} gagal (${res.status})`)
  }
  return json
}

const httpUrl = (v: unknown): string | undefined =>
  typeof v === 'string' && /^https?:\/\//i.test(v) ? v : undefined

function nameOf(raw: any, fallback: string): string {
  if (!raw) return fallback
  if (typeof raw === 'string') return raw
  return String(raw.unique_id || raw.uniqueId || raw.nickname || fallback)
}

function sourceLabel(p: any): BotPreset['source'] {
  const raw = String(p?.source ?? p?.from ?? p?.origin ?? '').toLowerCase()
  if (/comment|komentar/.test(raw)) return 'Dari komentar'
  if (/owner|author|caption|desc|pemilik/.test(raw)) return 'Dari pemilik video'
  return undefined
}

export async function findPresets(base: string, videoUrl: string): Promise<FindResult> {
  const json = await callApi(base, '/api/find', { url: videoUrl })
  // Mode cadangan: biar bot Telegram langsung menelusuri kreatornya.
  if (json.fallback) throw new Error('Server pencari gagal')

  // Backend bisa mengirim bentuk baru (level atas) atau bentuk lama (dibungkus "data").
  const dataWrap = json.data || {}
  const vData = json.video || dataWrap.video || {}

  const author = nameOf(json.author || vData.author || dataWrap.author, 'Unknown')

  const s = vData.stats || vData.statistics || json.stats || dataWrap.stats || {}
  const rawMusic = vData.music || json.music || dataWrap.music || {}

  const source: any[] = Array.isArray(json.presets)
    ? json.presets
    : Array.isArray(dataWrap.presets)
      ? dataWrap.presets
      : []

  const presets: BotPreset[] = source
    .map((p: any) => ({
      url: String(p?.url || ''),
      size: p?.size ? String(p.size) : undefined,
      author: nameOf(p?.author, author),
      source: sourceLabel(p),
    }))
    .filter((p) => /^https?:\/\//i.test(p.url))

  return {
    video: {
      author,
      views: s.play_count ?? s.views ?? vData.play_count,
      likes: s.digg_count ?? s.likes ?? vData.digg_count,
      comments: s.comment_count ?? s.comments ?? vData.comment_count,
      musicTitle: typeof rawMusic.title === 'string' ? rawMusic.title : undefined,
      playUrl: httpUrl(vData.hdplay) ?? httpUrl(vData.play) ?? httpUrl(dataWrap.rawVideoUrl),
      cover: httpUrl(vData.cover) ?? httpUrl(dataWrap.cover),
    },
    presets,
  }
}

export async function searchVideos(base: string, query: string): Promise<SearchItem[]> {
  const json = await callApi(base, '/api/search', { q: query })
  const items: any[] = Array.isArray(json.items) ? json.items : []

  return items
    .map((it: any) => ({
      id: String(it.id || it.aweme_id || ''),
      url: String(it.url || it.share_url || ''),
      title: typeof it.title === 'string' && it.title ? it.title : 'Tanpa Judul',
      author:
        typeof it.author === 'object' && it.author !== null
          ? String(it.author.uniqueId || it.author.unique_id || 'Anonim')
          : String(it.author || 'Anonim'),
      platform: String(it.platform || 'TikTok'),
    }))
    .filter((it) => /^https?:\/\//i.test(it.url))
}
