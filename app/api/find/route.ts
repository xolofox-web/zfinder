import { NextResponse } from 'next/server'

export async function GET(req: Request) {
  const { searchParams } = new URL(req.url)
  const targetUrl = searchParams.get('url')

  if (!targetUrl) {
    return NextResponse.json({ ok: false, error: 'URL wajib diisi' }, { status: 400 })
  }

  try {
    // Gunakan mode=deep agar komentar dan balasan ikut dicek (sesuai docs)
    const res = await fetch(`https://am.izzxd.my.id/api/find?url=${encodeURIComponent(targetUrl)}&mode=deep`, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
        'Referer': 'https://am.izzxd.my.id/'
      }
    })

    const json = await res.json()
    
    if (!res.ok || json.status === false) {
        throw new Error(json.error || json.message || 'API pusat gagal memproses link ini.')
    }

    const vData = json.video || {};
    const rawAuthor = json.author || vData.author || {};

    // 1. EKSTRAKSI URL VIDEO (Berdasarkan struktur JSON asli TikTok)
    let videoUrl = null;
    if (vData.play_addr && vData.play_addr.url_list && vData.play_addr.url_list.length > 0) {
        videoUrl = vData.play_addr.url_list[0];
    } else if (vData.download_addr && vData.download_addr.url_list && vData.download_addr.url_list.length > 0) {
        videoUrl = vData.download_addr.url_list[0];
    } else if (vData.bitrateInfo && vData.bitrateInfo.length > 0) {
        videoUrl = vData.bitrateInfo[0]?.PlayAddr?.UrlList?.[0];
    }

    if (!videoUrl) {
        throw new Error('URL video tidak ditemukan dalam respons API.')
    }

    // 2. EKSTRAKSI COVER
    let coverUrl = null;
    if (typeof vData.cover === 'string') coverUrl = vData.cover;
    else if (typeof vData.origin_cover === 'string') coverUrl = vData.origin_cover;

    // 3. EKSTRAKSI AUTHOR
    let authorName = 'Unknown';
    if (rawAuthor.uniqueId) authorName = rawAuthor.uniqueId;
    else if (rawAuthor.unique_id) authorName = rawAuthor.unique_id;
    else if (rawAuthor.nickname) authorName = rawAuthor.nickname;
    else if (typeof json.author === 'string') authorName = json.author;

    // 4. EKSTRAKSI STATISTIK
    const s = vData.stats || vData.statistics || json.stats || {};
    const views = s.play_count || s.views || 0;
    const likes = s.digg_count || s.likes || 0;
    const comments = s.comment_count || s.comments || 0;

    // 5. EKSTRAKSI MUSIK
    const mData = vData.music || {};
    let musicUrl = null;
    if (mData.play_url && mData.play_url.url_list && mData.play_url.url_list.length > 0) {
        musicUrl = mData.play_url.url_list[0];
    }
    let musicAuthor = authorName;
    if (mData.author) {
        musicAuthor = typeof mData.author === 'object' ? (mData.author.unique_id || mData.author.nickname || authorName) : mData.author;
    }

    // 6. EKSTRAKSI PRESETS (Sesuai scrape.js)
    const presets = Array.isArray(json.presets) ? json.presets.map((p: any) => ({
        url: p.url || '',
        title: p.title || 'Alight Motion Preset',
        size: p.size || 'Unknown',
        author: p.author || authorName,
        thumb: p.thumb || p.cover || coverUrl
    })) : [];

    return NextResponse.json({
      ok: true,
      data: {
        rawVideoUrl: videoUrl,
        cover: coverUrl,
        author: authorName,
        stats: { views, likes, comments },
        music: {
          title: mData.title || 'Original Audio',
          author: musicAuthor,
          cover: mData.cover || null,
          url: musicUrl
        },
        presets: presets
      }
    })

  } catch (error: any) {
    return NextResponse.json({ ok: false, error: error.message }, { status: 500 })
  }
}