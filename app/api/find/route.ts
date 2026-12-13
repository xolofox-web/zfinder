import { NextResponse } from 'next/server'

// TAMBAHAN: Naikkan batas waktu Vercel agar API am.izzxd selesai mengecek komentar
export const maxDuration = 60; 
export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  const { searchParams } = new URL(req.url)
  const targetUrl = searchParams.get('url')

  if (!targetUrl) {
    return NextResponse.json({ ok: false, error: 'URL wajib diisi' }, { status: 400 })
  }

  try {
    // Panggil API PERSIS seperti scrape.js (tanpa mode=deep, tanpa fungsi sisir)
    const res = await fetch(`https://am.izzxd.my.id/api/find?url=${encodeURIComponent(targetUrl)}`, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
        'Referer': 'https://am.izzxd.my.id'
      },
      cache: 'no-store'
    })

    const json = await res.json()
    
    // Validasi persis seperti scrape.js
    if (!res.ok || json.status === false || json.ok === false) {
        throw new Error(json.error || json.message || 'API pusat gagal memproses link ini.')
    }

    // AMBIL SRC LANGSUNG (Sesuai Screenshot JSON)
    const vData = json.video || {};
    const videoUrl = vData.src || vData.proxy || json.src || json.proxy;

    if (!videoUrl) {
        throw new Error('URL video (src) tidak ditemukan di dalam respons API.')
    }

    // AMBIL DATA LAINNYA
    const rawAuthor = json.author || vData.author || {};
    let authorName = 'Unknown';
    if (rawAuthor.uniqueId) authorName = rawAuthor.uniqueId;
    else if (rawAuthor.unique_id) authorName = rawAuthor.unique_id;
    else if (rawAuthor.nickname) authorName = rawAuthor.nickname;

    const comments = json.comments || vData.stats?.comment_count || 0;
    const presets = Array.isArray(json.presets) ? json.presets : [];

    return NextResponse.json({
      ok: true,
      data: {
        rawVideoUrl: videoUrl,
        cover: vData.cover || null,
        author: authorName,
        stats: { 
          views: vData.stats?.play_count || 0, 
          likes: vData.stats?.digg_count || 0, 
          comments: comments 
        },
        music: {
          title: vData.music?.title || 'Original Audio',
          author: vData.music?.author || authorName,
          cover: vData.music?.cover || null,
          url: null
        },
        presets: presets.map((p: any) => ({
          url: p.url || '',
          title: p.title || 'Alight Motion Preset',
          size: p.type || p.size || 'Unknown', 
          author: p.detail || authorName,
          thumb: p.thumb || vData.cover || null
        }))
      }
    })

  } catch (error: any) {
    return NextResponse.json({ ok: false, error: error.message }, { status: 500 })
  }
}