import { NextResponse } from 'next/server'
import { logBotError } from '@/lib/bot-store'
import { fetchTikTokOembed, traceCreatorSource } from '@/lib/trace'

// Minta waktu eksekusi lebih panjang ke Vercel (butuh plan yang mendukung custom duration;
// kalau plan-nya nggak support, baris ini diabaikan dan tetap pakai default platform).
export const maxDuration = 60

const UPSTREAM_BASE = 'https://am.izzxd.my.id'
const DEFAULT_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
  Referer: `${UPSTREAM_BASE}/`,
}

// FUNGSI SISIR SUPER AGRESIF: Mencari URL video di manapun dia berada di dalam JSON
function extractVideoUrl(data: any): string | null {
  if (!data) return null

  // Jika datanya string dan berawalan http & mengandung tiktok/video
  if (typeof data === 'string') {
    if (data.startsWith('http') && (data.includes('tiktok.com') || data.includes('.mp4') || data.includes('snaptik'))) {
      return data
    }
    return null
  }

  // Jika datanya Array, looping isinya
  if (Array.isArray(data)) {
    for (const item of data) {
      const found = extractVideoUrl(item)
      if (found) return found
    }
  }

  // Jika datanya Object, cek key yang sering dipakai, lalu sisir semua key lainnya
  if (typeof data === 'object') {
    if (data.video && typeof data.video === 'object') {
      if (data.video.src) return data.video.src
      if (data.video.proxy) {
        return data.video.proxy.startsWith('http') ? data.video.proxy : `${UPSTREAM_BASE}${data.video.proxy}`
      }
    }

    if (data.src) return data.src
    if (data.proxy) return data.proxy
    if (data.play_addr?.url_list?.[0]) return data.play_addr.url_list[0]
    if (data.download_addr?.url_list?.[0]) return data.download_addr.url_list[0]
    if (data.url_list?.[0]) return data.url_list[0]
    if (data.play?.url_list?.[0]) return data.play.url_list[0]

    for (const key of Object.keys(data)) {
      const found = extractVideoUrl(data[key])
      if (found) return found
    }
  }
  return null
}

// FUNGSI SISIR UNTUK PRESET ALIGHT MOTION.
// Filosofinya sama kayak extractVideoUrl di atas: jangan cuma percaya satu field (json.presets),
// tapi nyisir rekursif ke seluruh respons buat nemuin link alight/drive di mana pun dia nyempil.
// Ini dipanggil sebagai fallback kalau json.presets kosong/tidak ada dari upstream.
function extractPresetsDeep(data: any, seen: Set<string> = new Set(), out: any[] = []): any[] {
  if (!data) return out

  if (Array.isArray(data)) {
    for (const item of data) extractPresetsDeep(item, seen, out)
    return out
  }

  if (typeof data === 'object') {
    const url = typeof data.url === 'string' ? data.url : null
    const looksLikePreset =
      !!url && (url.includes('alightcreative.com') || url.includes('alight.link') || url.includes('drive.google.com'))

    if (looksLikePreset && url && !seen.has(url)) {
      seen.add(url)
      out.push(data)
    }

    for (const key of Object.keys(data)) {
      const val = (data as any)[key]
      if (val && typeof val === 'object') {
        extractPresetsDeep(val, seen, out)
      } else if (
        typeof val === 'string' &&
        (val.includes('alightcreative.com') || val.includes('alight.link')) &&
        !seen.has(val)
      ) {
        seen.add(val)
        out.push({ url: val, title: data.title || data.name || 'Alight Motion Preset' })
      }
    }
  }

  return out
}

async function fetchWithTimeout(url: string, ms: number, init: RequestInit = {}) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), ms)
  try {
    return await fetch(url, {
      ...init,
      headers: { ...DEFAULT_HEADERS, ...(init.headers || {}) },
      signal: controller.signal,
    })
  } finally {
    clearTimeout(timer)
  }
}

// Link TikTok sering dibagikan dalam bentuk short link (vt.tiktok.com / vm.tiktok.com / tiktok.com/t/...).
// Beberapa API finder gagal/"video tidak ditemukan" kalau dikasih short link mentah karena butuh
// URL kanonik (tiktok.com/@user/video/xxxx). Di sini kita resolve dulu redirect-nya sebelum
// dikirim ke /api/find, biar nggak gagal di depan kayak di screenshot.
async function resolveShortLink(url: string): Promise<string> {
  if (!/vt\.tiktok\.com|vm\.tiktok\.com|tiktok\.com\/t\//i.test(url)) return url

  // Dibatasi ketat (maks 3 hop, 3 detik/hop -> worst-case 9 detik) supaya nggak ikut
  // menghabiskan jatah waktu function kalau TikTok lagi lambat ngasih redirect.
  let current = url
  try {
    for (let i = 0; i < 3; i++) {
      const res = await fetchWithTimeout(current, 3000, { redirect: 'manual' })
      const loc = res.headers.get('location')
      if ([301, 302, 307, 308].includes(res.status) && loc) {
        current = loc.startsWith('http') ? loc : new URL(loc, current).toString()
        continue
      }
      break
    }
  } catch {
    // Gagal resolve ya sudah, pakai link aslinya — biar tetap dicoba daripada error duluan di sini
  }
  return current
}

async function callFindApi(targetUrl: string, timeoutMs = 12000) {
  const res = await fetchWithTimeout(`${UPSTREAM_BASE}/api/find?url=${encodeURIComponent(targetUrl)}`, timeoutMs)

  let json: any = null
  try {
    json = await res.json()
  } catch {
    throw new Error(`API pusat mengembalikan respons yang tidak bisa dibaca (status ${res.status})`)
  }

  if (!res.ok || json?.status === false || json?.ok === false) {
    throw new Error(json?.error || json?.message || `API pusat gagal memproses link ini (status ${res.status})`)
  }

  return json
}

export async function GET(req: Request) {
  const { searchParams } = new URL(req.url)
  const rawUrl = searchParams.get('url')

  if (!rawUrl) {
    return NextResponse.json({ ok: false, error: 'URL wajib diisi' }, { status: 400 })
  }

  const targetUrl = rawUrl.trim()

  let resolvedUrl = targetUrl
  try {
    resolvedUrl = await resolveShortLink(targetUrl)

    // Satu kali panggilan dengan timeout yang dibatasi (bukan retry berlapis) —
    // total worst-case (resolve short link + call ini) tetap jauh di bawah maxDuration di atas.
    const json: any = await callFindApi(resolvedUrl)

    // 1. CARI URL VIDEO MENGGUNAKAN FUNGSI SISIR
    let videoUrl = extractVideoUrl(json)

    if (!videoUrl && json.video?.src) {
      videoUrl = json.video.src
    }
    if (!videoUrl && json.video?.proxy) {
      videoUrl = json.video.proxy.startsWith('http') ? json.video.proxy : `${UPSTREAM_BASE}${json.video.proxy}`
    }

    if (!videoUrl) {
      throw new Error('Video tidak dapat diproses. Pastikan link valid dan bukan video private.')
    }

    // 2. AMBIL DATA LAINNYA
    const vData = json.video || {}
    const rawAuthor = json.author || vData.author || {}

    let authorName = 'Unknown'
    if (rawAuthor.uniqueId) authorName = rawAuthor.uniqueId
    else if (rawAuthor.unique_id) authorName = rawAuthor.unique_id
    else if (rawAuthor.nickname) authorName = rawAuthor.nickname
    else if (typeof json.author === 'string') authorName = json.author

    const s = vData.stats || vData.statistics || json.stats || {}
    const views = s.play_count || s.views || 0
    const likes = s.digg_count || s.likes || 0
    const comments = s.comment_count || s.comments || json.comments || 0

    const mData = vData.music || {}
    let musicUrl = extractVideoUrl(mData) // Gunakan fungsi sisir untuk musik juga

    let musicAuthor = authorName
    if (mData.author) {
      musicAuthor = typeof mData.author === 'object' ? mData.author.unique_id || mData.author.nickname || authorName : mData.author
    }

    // 3. EKSTRAKSI PRESET ALIGHT MOTION
    //    Ikuti pola finder() di scrape.js dulu: baca json.presets langsung.
    //    Kalau kosong/tidak ada (beda nama field dari upstream, dsb), baru nyisir rekursif
    //    ke seluruh respons pakai extractPresetsDeep di atas.
    let presetsRaw: any[] = Array.isArray(json.presets) ? json.presets : []
    let presetSource: 'field' | 'deep-scan' | 'none' = presetsRaw.length ? 'field' : 'none'

    if (presetsRaw.length === 0) {
      const found = extractPresetsDeep(json)
      if (found.length > 0) {
        presetsRaw = found
        presetSource = 'deep-scan'
      }
    }

    const presets = presetsRaw.map((p: any) => ({
      url: p.url || '',
      title: p.title || 'Alight Motion Preset',
      size: p.size || p.type || 'Unknown',
      author: p.author || p.detail || authorName,
      thumb: p.thumb || p.cover || vData.cover || null,
    }))

    const musicPayload = {
      title: mData.title || 'Original Audio',
      author: musicAuthor,
      cover: mData.cover || null,
      url: musicUrl,
      play_url: musicUrl,
    }
    const statsPayload = { views, likes, comments }

    return NextResponse.json({
      ok: true,
      // Bentuk yang dibaca page.tsx: json.video.play, json.author, json.stats, json.music, json.presets.
      video: {
        play: videoUrl,
        hdplay: videoUrl,
        cover: vData.cover || vData.origin_cover || null,
        title: typeof vData.title === 'string' ? vData.title : undefined,
        author: authorName,
        stats: statsPayload,
        music: musicPayload,
      },
      author: authorName,
      stats: statsPayload,
      music: musicPayload,
      presets,
      presetSource, // berguna buat debug: 'field' | 'deep-scan' | 'none'

      // Dipertahankan buat kompatibilitas/testing manual lewat browser (seperti yang kamu tes kemarin).
      data: {
        rawVideoUrl: videoUrl,
        cover: vData.cover || vData.origin_cover || null,
        author: authorName,
        stats: statsPayload,
        music: musicPayload,
        presets,
        presetSource,
      },
    })
  } catch (error: any) {
    await logBotError({
      source: 'api_find',
      functionName: 'GET /api/find',
      error,
      route: '/api/find',
      httpStatus: 500,
      requestId: req.headers.get('x-vercel-id'),
    })
    // Cadangan: info kreator dari oEmbed resmi TikTok, preset dicari lewat penelusuran kreator.
    // Video dan statistik dari TikWM (sudah dipakai juga di lib/trace.ts).
    const tw: any = await fetchWithTimeout(`https://www.tikwm.com/api/?url=${encodeURIComponent(resolvedUrl)}&hd=1`, 8000)
      .then((r) => r.json())
      .then((j) => (j?.code === 0 ? j.data : null))
      .catch(() => null)
    const vi = tw?.author?.unique_id ? null : await fetchTikTokOembed(resolvedUrl).catch(() => null)
    const author = tw?.author?.unique_id || vi?.author
    if (author) {
      const abs = (u: unknown) => (typeof u === 'string' && u ? new URL(u, 'https://www.tikwm.com').toString() : null)
      const stats = { views: tw?.play_count, likes: tw?.digg_count, comments: tw?.comment_count }
      const musicUrl = abs(tw?.music_info?.play || tw?.music)
      const music = { title: tw?.music_info?.title, author: tw?.music_info?.author, cover: abs(tw?.music_info?.cover), url: musicUrl, play_url: musicUrl }
      const play = abs(tw?.play)
      // Preset dari penelusuran kreator, dibatasi 20 detik supaya bot tidak keburu timeout.
      const info = { url: resolvedUrl, id: tw?.id ? String(tw.id) : vi?.id, author, caption: tw?.title || vi?.caption, coverUrl: abs(tw?.cover) ?? vi?.coverUrl }
      const traced: any = await Promise.race([
        traceCreatorSource(author, undefined, info).catch(() => null),
        new Promise((r) => setTimeout(() => r(null), 20000)),
      ])
      const presets = (traced?.presets ?? [])
        .filter((p: any) => p.state !== 'dead')
        .map((p: any) => ({ url: p.url, title: 'Alight Motion Preset', author, source: 'Dari pemilik video' }))
      return NextResponse.json({
        ok: true,
        fallback: true,
        video: {
          play,
          hdplay: abs(tw?.hdplay) ?? play,
          cover: abs(tw?.cover) ?? vi?.coverUrl ?? null,
          title: tw?.title || vi?.caption,
          author,
          stats,
          music,
        },
        author,
        stats,
        music,
        presets,
        presetSource: presets.length ? 'trace' : 'none',
      })
    }
    return NextResponse.json({ ok: false, error: 'Pencarian gagal. Coba lagi.' }, { status: 500 })
  }
}
