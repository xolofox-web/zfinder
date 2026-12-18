// lib/trace-sources.ts
// Sumber postingan tambahan selain Saluran WhatsApp: YouTube.
// Tanpa API key: nama channel -> channelId (dari halaman channel) -> RSS publik
// https://www.youtube.com/feeds/videos.xml?channel_id=UC...  (judul, deskripsi lengkap, tanggal, thumbnail).
// Hasilnya dibentuk menjadi ChannelPost, jadi langsung bisa dipakai matchPosts() dan extractPresetUrls().
import { UA, isPublicHost, type ChannelPost } from '@/lib/trace-match'

const MIN = 60_000
const YT_ID = /^UC[\w-]{22}$/
const isYouTubeHost = (h: string) => h === 'youtube.com' || h.endsWith('.youtube.com')

// ---------- cache kecil (memori instance) ----------
const store = new Map<string, { v: unknown; exp: number }>()
function recall<T>(k: string): T | undefined {
  const e = store.get(k)
  if (!e) return undefined
  if (e.exp < Date.now()) {
    store.delete(k)
    return undefined
  }
  return e.v as T
}
function remember<T>(k: string, v: T, ttlMs: number) {
  if (store.size > 300) store.delete(store.keys().next().value as string)
  store.set(k, { v, exp: Date.now() + ttlMs })
}

async function getText(url: string, ms: number, accept = 'text/html,*/*'): Promise<{ text: string | null; status: number; note: string }> {
  try {
    const u = new URL(url)
    if (u.protocol !== 'https:' || !isPublicHost(u.hostname.toLowerCase()) || !isYouTubeHost(u.hostname.toLowerCase())) {
      return { text: null, status: 0, note: 'host tidak diizinkan' }
    }
    const res = await fetch(u, {
      headers: {
        'User-Agent': UA,
        Accept: accept,
        'Accept-Language': 'id-ID,id;q=0.9,en;q=0.7',
        Cookie: 'CONSENT=YES+1; SOCS=CAI', // lewati halaman persetujuan cookie
      },
      redirect: 'follow',
      signal: AbortSignal.timeout(ms),
      cache: 'no-store',
    })
    // Redirect harus tetap di YouTube.
    let finalHost = ''
    try {
      finalHost = new URL(res.url).hostname.toLowerCase()
    } catch {
      /* abaikan */
    }
    if (finalHost && !isYouTubeHost(finalHost)) {
      res.body?.cancel().catch(() => undefined)
      return { text: null, status: res.status, note: `redirect ke ${finalHost}` }
    }
    if (!res.ok) {
      res.body?.cancel().catch(() => undefined)
      return { text: null, status: res.status, note: `HTTP ${res.status}` }
    }
    return { text: (await res.text()).slice(0, 1_500_000), status: res.status, note: 'ok' }
  } catch (e) {
    const timeout = e instanceof Error && (e.name === 'TimeoutError' || e.name === 'AbortError')
    return { text: null, status: 0, note: timeout ? 'timeout' : 'koneksi gagal' }
  }
}

// ---------- mengenali channel YouTube dari sebuah link ----------

export type YoutubeRef = { id?: string; pageUrl: string }

// Hanya link CHANNEL (@nama, /channel/UC..., /c/nama, /user/nama), bukan link video / playlist.
export function youtubeRefFromUrl(raw: string): YoutubeRef | null {
  try {
    const u = new URL(raw)
    if (!isYouTubeHost(u.hostname.toLowerCase())) return null
    const seg = u.pathname.split('/').filter(Boolean)
    if (seg[0]?.startsWith('@') && seg[0].length > 2) return { pageUrl: `https://www.youtube.com/${seg[0]}` }
    if (seg[0] === 'channel' && YT_ID.test(seg[1] ?? '')) return { id: seg[1], pageUrl: `https://www.youtube.com/channel/${seg[1]}` }
    if ((seg[0] === 'c' || seg[0] === 'user') && seg[1]) return { pageUrl: `https://www.youtube.com/${seg[0]}/${seg[1]}` }
    return null
  } catch {
    return null
  }
}

// Tebakan: kreator sering memakai nama yang sama di YouTube. Harus DIVERIFIKASI sebelum dipercaya.
export const youtubeGuessFromHandle = (handle: string): YoutubeRef => ({ pageUrl: `https://www.youtube.com/@${handle}` })

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

export type YoutubeChannel = {
  id: string
  title?: string
  linksTikTok: boolean // halaman channel menautkan ke profil TikTok yang dimaksud
}

export async function resolveYoutubeChannel(ref: YoutubeRef, tiktokHandle?: string): Promise<{ channel: YoutubeChannel | null; note: string }> {
  const ck = `yt-ch:${ref.pageUrl}:${tiktokHandle ?? ''}`
  const hit = recall<{ channel: YoutubeChannel | null; note: string }>(ck)
  if (hit) return hit

  const page = await getText(ref.pageUrl, 5000)
  if (!page.text) {
    const r = { channel: null, note: `halaman channel gagal (${page.note})` }
    if (page.status === 404) remember(ck, r, 30 * MIN)
    return r
  }
  const html = page.text
  const id =
    ref.id ??
    html.match(/<link rel="canonical" href="https:\/\/www\.youtube\.com\/channel\/(UC[\w-]{22})"/)?.[1] ??
    html.match(/"(?:channelId|externalId|browseId)":"(UC[\w-]{22})"/)?.[1]
  if (!id) return { channel: null, note: 'channelId tidak ditemukan di halaman' }

  const title = html.match(/<meta property="og:title" content="([^"]*)"/)?.[1]
  const flat = html.replace(/\\u002F/gi, '/').replace(/%2F/gi, '/').replace(/%40/gi, '@')
  const linksTikTok = tiktokHandle
    ? new RegExp(`tiktok\\.com/@${escapeRe(tiktokHandle)}(?![\\w.])`, 'i').test(flat)
    : false

  const r = { channel: { id, title, linksTikTok }, note: 'ok' }
  remember(ck, r, 6 * 60 * MIN)
  return r
}

// ---------- membaca RSS ----------

const unxml = (s: string) =>
  s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&amp;/g, '&')

export function parseYoutubeFeed(xml: string, channelId: string): ChannelPost[] {
  const out: ChannelPost[] = []
  for (const e of xml.split('<entry>').slice(1)) {
    const vid = e.match(/<yt:videoId>([^<]+)<\/yt:videoId>/)?.[1]
    if (!vid) continue
    const title = unxml(e.match(/<title>([\s\S]*?)<\/title>/)?.[1] ?? '').trim()
    const desc = unxml(e.match(/<media:description>([\s\S]*?)<\/media:description>/)?.[1] ?? '').trim()
    const t = Date.parse(e.match(/<published>([^<]+)<\/published>/)?.[1] ?? '')
    const text = [title, desc].filter(Boolean).join('\n').slice(0, 4000)
    const links = [...new Set((text.match(/https?:\/\/[^\s"'<>)\]]+/gi) ?? []).map((l) => l.replace(/[.,;!?]+$/, '')))]
    out.push({
      id: `yt:${channelId}/${vid}`,
      source: 'youtube',
      url: `https://www.youtube.com/watch?v=${vid}`,
      text,
      links,
      thumbUrl: `https://i.ytimg.com/vi/${vid}/hqdefault.jpg`,
      postedAt: Number.isFinite(t) ? t : undefined,
      hasVideo: true,
    })
  }
  return out
}

export async function readYoutubePosts(channelId: string, limit = 15): Promise<{ posts: ChannelPost[]; note: string }> {
  if (!YT_ID.test(channelId)) return { posts: [], note: 'channelId tidak valid' }
  const ck = `yt-feed:${channelId}`
  const hit = recall<ChannelPost[]>(ck)
  if (hit) return { posts: hit.slice(0, limit), note: `${hit.length} video (cache)` }

  const feed = await getText(`https://www.youtube.com/feeds/videos.xml?channel_id=${channelId}`, 5000, 'application/atom+xml,text/xml,*/*')
  if (!feed.text) return { posts: [], note: `RSS gagal (${feed.note})` }
  const posts = parseYoutubeFeed(feed.text, channelId)
  if (posts.length > 0) remember(ck, posts, 30 * MIN)
  return { posts: posts.slice(0, limit), note: `${posts.length} video dibaca` }
}

// Satu pintu: dari link channel (atau tebakan nama) sampai postingan.
export async function readYoutubeSource(
  ref: YoutubeRef,
  o: { tiktokHandle?: string; requireVerified?: boolean } = {}
): Promise<{ posts: ChannelPost[]; note: string; channelId?: string }> {
  const { channel, note } = await resolveYoutubeChannel(ref, o.tiktokHandle)
  if (!channel) return { posts: [], note: `YouTube ${ref.pageUrl}: ${note}` }
  if (o.requireVerified && !channel.linksTikTok) {
    return { posts: [], note: `YouTube ${channel.title ?? channel.id}: ada, tapi tidak terbukti milik @${o.tiktokHandle} (tebakan nama dibuang)`, channelId: channel.id }
  }
  const { posts, note: n2 } = await readYoutubePosts(channel.id)
  return { posts, note: `YouTube ${channel.title ?? channel.id}: ${n2}`, channelId: channel.id }
}
