const BASE = process.env.AM_API_BASE_URL || 'https://am.izzxd.my.id'
const TIMEOUT = Number(process.env.AM_API_TIMEOUT_MS) || 30000

// 1. KITA UBAH UA AGAR SAMA PERSIS DENGAN SCRIPT SCRAPE.JS KAMU
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36'

type AmFetchOptions = {
  method?: 'GET' | 'POST'
  params?: Record<string, string>
  body?: unknown
}

async function amFetch<T = unknown>(path: string, opts: AmFetchOptions = {}): Promise<T> {
  const url = new URL(path, BASE)
  if (opts.method !== 'POST' && opts.params) {
    for (const [k, v] of Object.entries(opts.params)) url.searchParams.set(k, v)
  }

  const headers: Record<string, string> = {
    'User-Agent': UA,
    Referer: BASE,
    Accept: 'application/json',
  }
  if (opts.method === 'POST') headers['Content-Type'] = 'application/json'

  const res = await fetch(url.toString(), {
    method: opts.method || 'GET',
    headers,
    body: opts.method === 'POST' ? JSON.stringify(opts.body ?? {}) : undefined,
    signal: AbortSignal.timeout(TIMEOUT),
    next: { revalidate: 30 },
  })

  if (!res.ok) {
    const text = await res.text().catch(() => '')
    let errorMsg = text || res.statusText
    try {
      const parsed = JSON.parse(text)
      if (parsed.error) errorMsg = parsed.error
      else if (parsed.message) errorMsg = parsed.message
    } catch (_) {}
    throw new Error(errorMsg.slice(0, 200))
  }
  return res.json() as Promise<T>
}

export type SearchItem = {
  id: string
  platform?: string
  url: string
  title?: string
  author?: string
  thumb?: string
  duration?: number
  views?: number
  music?: string
}

export type SearchResponse = {
  platform: string
  items: SearchItem[]
  cursor: string | null
  hasMore: boolean
  total: number
}

export type FindPreset = {
  url: string
  title?: string
  type?: string
}

export type FindResponse = {
  video?: unknown
  author?: string
  presets: FindPreset[]
  scanned?: number
}

export async function searchPresets(query: string): Promise<SearchResponse> {
  const raw = await amFetch<{
    items?: SearchItem[]
    cursor?: string
    hasMore?: boolean
    platform?: string
  }>('/api/search', { params: { q: query, filter: 'preset' } })

  const items = Array.isArray(raw.items) ? raw.items : []
  return {
    platform: raw.platform || 'tiktok',
    items,
    cursor: raw.cursor ?? null,
    hasMore: !!raw.hasMore,
    total: items.length,
  }
}

export async function findPresets(videoUrl: string): Promise<FindResponse> {
  const trimmed = videoUrl.trim()
  
  // 2. KITA TIRU LOGIKA FINDER DARI SCRAPE.JS
  // Jika yang dimasukkan adalah link Alight atau Drive, langsung bypass ke detail (return 1 preset)
  if (trimmed.includes('alightcreative.com') || trimmed.includes('alight.link') || trimmed.includes('drive.google.com')) {
    return {
      video: null,
      author: 'Direct Link',
      presets: [{ url: trimmed, title: 'Direct Preset Link', type: 'direct' }],
      scanned: 1
    }
  }

  // Jika link video (TikTok/IG), tembak ke /api/find
  const raw = await amFetch<{
    video?: unknown
    author?: string
    presets?: FindPreset[]
    scanned?: number
  }>('/api/find', { params: { url: trimmed } })

  return {
    video: raw.video,
    author: raw.author,
    presets: Array.isArray(raw.presets) ? raw.presets : [],
    scanned: raw.scanned,
  }
}

export async function fetchPresetXml(target: string): Promise<{ xml: string; name: string }> {
  const t = target.trim()
  if (!t) throw new Error('Target preset kosong')

  if (t.includes('drive.google.com')) {
    const r = await amFetch<{ xml?: string; name?: string }>('/api/drive-xml', {
      params: { url: t },
    })
    return { xml: r.xml || '', name: r.name || 'preset.xml' }
  }

  if (t.includes('alightcreative.com') || t.includes('alight.link')) {
    const r = await amFetch<{ xml?: string; name?: string }>('/api/project-xml', {
      params: { url: t },
    })
    return { xml: r.xml || '', name: r.name || 'preset.xml' }
  }

  if (t.startsWith('http://') || t.startsWith('https://')) {
    const r = await amFetch<{ xml?: string; name?: string }>('/api/remote-xml', {
      params: { url: t },
    })
    return { xml: r.xml || '', name: r.name || 'preset.xml' }
  }

  const clean = t.endsWith('.xml') ? t : `${t}.xml`
  const r = await amFetch<{ xml?: string; name?: string }>('/api/remote-xml', {
    params: { url: `/preset/${encodeURIComponent(clean)}` },
  })
  return { xml: r.xml || '', name: r.name || clean }
}

export const AM_BASE_URL = BASE