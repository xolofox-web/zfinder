// lib/trace-store.ts
// Penghubung ke Supabase untuk postingan Saluran WhatsApp yang dibaca oleh wa-worker (HP Android + Termux).
//
// Alur otomatis untuk saluran MANA PUN (tidak perlu mengisi database sendiri):
//   1. Bot menemukan tautan saluran -> kalau belum dikenal, didaftarkan otomatis (status 'pending').
//   2. Bot menunggu beberapa detik sampai worker memprosesnya (worker memeriksa 'pending' tiap ~3 detik).
//   3. Begitu aktif, postingan langsung dibaca dan dipakai untuk pencocokan.
// Tiap pembacaan juga memperbarui requested_at, supaya worker hanya memantau saluran yang masih dipakai.
//
// Env (server saja): SUPABASE_URL (atau NEXT_PUBLIC_SUPABASE_URL) dan SUPABASE_SERVICE_ROLE_KEY.
import type { ChannelPost } from '@/lib/trace-match'

export type WaReadState =
  | 'ready' // saluran aktif di worker (postingan bisa saja masih kosong)
  | 'registered' // baru didaftarkan sekarang, worker belum selesai dalam batas waktu tunggu
  | 'pending' // sudah terdaftar, worker belum selesai dalam batas waktu tunggu
  | 'error' // worker gagal mengikuti / membaca saluran ini
  | 'unavailable' // Supabase tidak terjangkau / env belum diatur
export type WaRead = { posts: ChannelPost[]; state: WaReadState; note: string }

type ChannelRow = { status: 'pending' | 'active' | 'error'; name: string | null; last_synced_at: string | null; error: string | null }
type PostRow = {
  message_id: string
  post_url: string | null
  text: string | null
  links: string[] | null
  thumb_hash: string | null
  posted_at: string | null
  has_video: boolean | null
}

export function channelCodeFromUrl(url: string): string | null {
  const m = url.match(/whatsapp\.com\/channel\/([A-Za-z0-9_-]{10,60})/i)
  return m ? m[1] : null
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

export async function readWhatsAppPosts(
  channelUrl: string,
  o: { limit?: number; ms?: number; waitMs?: number } = {}
): Promise<WaRead> {
  const code = channelCodeFromUrl(channelUrl)
  if (!code) return { posts: [], state: 'unavailable', note: 'kode saluran tidak terbaca dari tautan' }
  const base = (process.env.SUPABASE_URL ?? process.env.NEXT_PUBLIC_SUPABASE_URL ?? '').replace(/\/+$/, '')
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY ?? ''
  if (!base || !key) return { posts: [], state: 'unavailable', note: 'env Supabase belum diatur' }

  const ms = o.ms ?? 3500
  const waitMs = Math.max(0, o.waitMs ?? 8000) // berapa lama menunggu worker memproses saluran baru
  const limit = Math.max(1, Math.min(o.limit ?? 60, 200))
  const enc = encodeURIComponent(code)
  const headers = { apikey: key, Authorization: `Bearer ${key}` }
  const get = (path: string) => fetch(`${base}/rest/v1/${path}`, { headers, signal: AbortSignal.timeout(ms), cache: 'no-store' })
  const started = Date.now()

  const getChannel = async (): Promise<ChannelRow | null> => {
    const r = await get(`wa_channels?code=eq.${enc}&select=status,name,last_synced_at,error&limit=1`)
    if (!r.ok) throw new Error(`Supabase HTTP ${r.status}`)
    return ((await r.json()) as ChannelRow[])[0] ?? null
  }

  const getPosts = async (): Promise<ChannelPost[]> => {
    const r = await get(
      `wa_channel_posts?channel_code=eq.${enc}&select=message_id,post_url,text,links,thumb_hash,posted_at,has_video` +
        `&order=posted_at.desc.nullslast&limit=${limit}`
    )
    if (!r.ok) throw new Error(`Supabase HTTP ${r.status}`)
    const rows = (await r.json()) as PostRow[]
    return rows.map((p) => {
      const t = p.posted_at ? Date.parse(p.posted_at) : NaN
      return {
        id: `${code}/${p.message_id}`,
        source: 'whatsapp' as const,
        url: p.post_url ?? undefined,
        text: p.text ?? '',
        links: Array.isArray(p.links) ? p.links : [],
        thumbHash: p.thumb_hash && /^[0-9a-f]{16}$/i.test(p.thumb_hash) ? p.thumb_hash.toLowerCase() : undefined,
        postedAt: Number.isFinite(t) ? t : undefined,
        hasVideo: !!p.has_video,
      }
    })
  }

  // Tandai saluran ini masih dipakai (worker hanya memantau saluran yang baru-baru ini diminta).
  const touch = fetch(`${base}/rest/v1/wa_channels?code=eq.${enc}`, {
    method: 'PATCH',
    headers: { ...headers, 'Content-Type': 'application/json', Prefer: 'return=minimal' },
    body: JSON.stringify({ requested_at: new Date().toISOString() }),
    signal: AbortSignal.timeout(ms),
  }).catch(() => undefined)

  try {
    let channel = await getChannel()
    let registered = false

    // Saluran belum dikenal: daftarkan otomatis (abaikan kalau sudah ada).
    if (!channel) {
      const reg = await fetch(`${base}/rest/v1/wa_channels?on_conflict=code`, {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json', Prefer: 'resolution=ignore-duplicates,return=minimal' },
        body: JSON.stringify({ code, status: 'pending' }),
        signal: AbortSignal.timeout(ms),
      })
      if (!reg.ok) return { posts: [], state: 'unavailable', note: `gagal mendaftarkan saluran (HTTP ${reg.status})` }
      registered = true
      channel = { status: 'pending', name: null, last_synced_at: null, error: null }
    }

    // Tunggu worker memproses (worker memeriksa 'pending' tiap ~3 detik).
    while (channel.status === 'pending' && Date.now() - started + 1000 <= waitMs) {
      await sleep(1000)
      const next = await getChannel().catch(() => null)
      if (next) channel = next
    }

    if (channel.status === 'pending') {
      const posts = registered ? [] : await getPosts().catch(() => [])
      return {
        posts,
        state: registered ? 'registered' : 'pending',
        note: `${registered ? 'saluran baru didaftarkan' : 'saluran terdaftar'}, worker belum selesai memprosesnya dalam ${Math.round(waitMs / 1000)} detik`,
      }
    }

    const posts = await getPosts()
    if (channel.status === 'error') {
      return { posts, state: 'error', note: `worker gagal pada saluran ini: ${channel.error ?? 'tanpa keterangan'} (${posts.length} postingan lama tersedia)` }
    }
    return {
      posts,
      state: 'ready',
      note:
        `${posts.length} postingan dibaca${channel.last_synced_at ? ` · sinkron terakhir ${channel.last_synced_at}` : ''}` +
        (registered ? ' · saluran baru, diproses otomatis' : ''),
    }
  } catch (e) {
    const timeout = e instanceof Error && (e.name === 'TimeoutError' || e.name === 'AbortError')
    return { posts: [], state: 'unavailable', note: timeout ? 'Supabase timeout' : 'Supabase tidak terjangkau' }
  } finally {
    await touch
  }
}
