import { NextResponse } from 'next/server'

// FUNGSI SISIR SUPER AGRESIF: Mencari URL video di manapun dia berada di dalam JSON
function extractVideoUrl(data: any): string | null {
  if (!data) return null;
  
  // Jika datanya string dan berawalan http & mengandung tiktok/video
  if (typeof data === 'string') {
    if (data.startsWith('http') && (data.includes('tiktok.com') || data.includes('.mp4') || data.includes('snaptik'))) {
      return data;
    }
    return null;
  }
  
  // Jika datanya Array, looping isinya
  if (Array.isArray(data)) {
    for (const item of data) {
      const found = extractVideoUrl(item);
      if (found) return found;
    }
  }
  
  // Jika datanya Object, cek key yang sering dipakai, lalu sisir semua key lainnya
  if (typeof data === 'object') {
    // PRIORITAS UTAMA: Cek key src dan proxy langsung dari objek video
    if (data.video && typeof data.video === 'object') {
        if (data.video.src) return data.video.src;
        if (data.video.proxy) {
            return data.video.proxy.startsWith('http') ? data.video.proxy : `https://am.izzxd.my.id${data.video.proxy}`;
        }
    }
    
    if (data.src) return data.src;
    if (data.proxy) return data.proxy;
    if (data.play_addr?.url_list?.[0]) return data.play_addr.url_list[0];
    if (data.download_addr?.url_list?.[0]) return data.download_addr.url_list[0];
    if (data.url_list?.[0]) return data.url_list[0];
    if (data.play?.url_list?.[0]) return data.play.url_list[0];
    
    for (const key of Object.keys(data)) {
      const found = extractVideoUrl(data[key]);
      if (found) return found;
    }
  }
  return null;
}

export async function GET(req: Request) {
  const { searchParams } = new URL(req.url)
  const targetUrl = searchParams.get('url')

  if (!targetUrl) {
    return NextResponse.json({ ok: false, error: 'URL wajib diisi' }, { status: 400 })
  }

  try {
    // PERBAIKAN: Hapus &mode=deep agar tidak error saat di-fetch
    const res = await fetch(`https://am.izzxd.my.id/api/find?url=${encodeURIComponent(targetUrl)}`, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
        'Referer': 'https://am.izzxd.my.id/'
      }
    })

    const json = await res.json()
    
    if (!res.ok || json.status === false || json.ok === false) {
        throw new Error(json.error || json.message || 'API pusat gagal memproses link ini.')
    }

    // 1. CARI URL VIDEO MENGGUNAKAN FUNGSI SISIR
    let videoUrl = extractVideoUrl(json);
    
    // JIKA GAGAL, PAKSA AMBIL DARI json.video.src
    if (!videoUrl && json.video?.src) {
        videoUrl = json.video.src;
    }
    // JIKA MASIH GAGAL, PAKAI PROXY API
    if (!videoUrl && json.video?.proxy) {
        videoUrl = json.video.proxy.startsWith('http') ? json.video.proxy : `https://am.izzxd.my.id${json.video.proxy}`;
    }
    
    if (!videoUrl) {
        throw new Error('Video tidak dapat diproses. Pastikan link valid dan bukan video private.')
    }

    // 2. AMBIL DATA LAINNYA
    const vData = json.video || {};
    const rawAuthor = json.author || vData.author || {};
    
    let authorName = 'Unknown';
    if (rawAuthor.uniqueId) authorName = rawAuthor.uniqueId;
    else if (rawAuthor.unique_id) authorName = rawAuthor.unique_id;
    else if (rawAuthor.nickname) authorName = rawAuthor.nickname;
    else if (typeof json.author === 'string') authorName = json.author;

    const s = vData.stats || vData.statistics || json.stats || {};
    const views = s.play_count || s.views || 0;
    const likes = s.digg_count || s.likes || 0;
    const comments = s.comment_count || s.comments || json.comments || 0;

    const mData = vData.music || {};
    let musicUrl = extractVideoUrl(mData); // Gunakan fungsi sisir untuk musik juga
    
    let musicAuthor = authorName;
    if (mData.author) {
        musicAuthor = typeof mData.author === 'object' ? (mData.author.unique_id || mData.author.nickname || authorName) : mData.author;
    }

    // 3. EKSTRAKSI PRESETS
    const presets = Array.isArray(json.presets) ? json.presets.map((p: any) => ({
        url: p.url || '',
        title: p.title || 'Alight Motion Preset',
        size: p.size || p.type || 'Unknown', 
        author: p.author || p.detail || authorName,
        thumb: p.thumb || p.cover || vData.cover || null
    })) : [];

    return NextResponse.json({
      ok: true,
      data: {
        rawVideoUrl: videoUrl,
        cover: vData.cover || vData.origin_cover || null,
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