import { NextResponse } from 'next/server'

// Fungsi untuk mengambil URL dari objek bersarang
const getDeepUrl = (obj: any): string | undefined => {
  if (!obj) return undefined;
  if (typeof obj === 'string' && obj.startsWith('http')) return obj;
  if (Array.isArray(obj) && obj.length > 0) return getDeepUrl(obj[0]);
  
  const possibleKeys = ['url_list', 'play_addr', 'download_addr', 'play', 'url', 'uri', 'src'];
  for (const key of possibleKeys) {
    if (obj[key]) {
      const val = getDeepUrl(obj[key]);
      if (val) return val;
    }
  }
  return undefined;
}

export async function GET(req: Request) {
  const { searchParams } = new URL(req.url)
  const targetUrl = searchParams.get('url')

  if (!targetUrl) {
    return NextResponse.json({ ok: false, error: 'URL wajib diisi' }, { status: 400 })
  }

  try {
    const res = await fetch(`https://am.izzxd.my.id/api/find?url=${encodeURIComponent(targetUrl)}`, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
        'Referer': 'https://am.izzxd.my.id/'
      }
    })

    const json = await res.json()
    if (!res.ok || !json.ok) throw new Error(json.error || 'Gagal mengekstrak video')

    const vData = json.video || {};
    
    // Ambil URL video mentah
    const rawVideoUrl = 
        getDeepUrl(vData.play) || 
        getDeepUrl(vData.hdplay) || 
        getDeepUrl(vData.play_addr) || 
        getDeepUrl(vData.download_addr) || 
        getDeepUrl(vData) || 
        getDeepUrl(json.play);

    if (!rawVideoUrl) throw new Error('URL Video tidak ditemukan dalam respons API')

    // Bersihkan data Author
    const rawAuthor = json.author || vData.author || {};
    let authorName = 'Unknown';
    if (typeof rawAuthor === 'string') authorName = rawAuthor;
    else if (rawAuthor.unique_id) authorName = String(rawAuthor.unique_id);
    else if (rawAuthor.uniqueId) authorName = String(rawAuthor.uniqueId);
    else if (rawAuthor.nickname) authorName = String(rawAuthor.nickname);

    // Bersihkan Statistik
    const s = vData.stats || vData.statistics || json.stats || {};
    const views = s.play_count ?? s.views ?? vData.play_count ?? 0;
    const likes = s.digg_count ?? s.likes ?? vData.digg_count ?? 0;
    const comments = s.comment_count ?? s.comments ?? vData.comment_count ?? 0;

    // Bersihkan Audio
    const rawMusic = vData.music || json.music || {};
    let musicAuthor = authorName;
    if (rawMusic.author) {
        musicAuthor = typeof rawMusic.author === 'object' 
            ? (rawMusic.author.unique_id || rawMusic.author.nickname || authorName)
            : String(rawMusic.author);
    }

    // Bersihkan Presets
    const safePresets = (Array.isArray(json.presets) ? json.presets : []).map((p: any) => {
      const pAuthor = p.author || {};
      let pAuthorStr = authorName;
      if (typeof pAuthor === 'string') pAuthorStr = pAuthor;
      else if (pAuthor.unique_id) pAuthorStr = String(pAuthor.unique_id);

      return {
        url: String(p.url || ''),
        title: String(p.title || 'Alight Motion Preset'),
        size: String(p.size || 'Unknown'),
        author: pAuthorStr,
        thumb: getDeepUrl(p.thumb) || getDeepUrl(p.cover) || getDeepUrl(vData.cover) || getDeepUrl(vData.origin_cover)
      }
    });

    // Kembalikan data bersih ke frontend
    return NextResponse.json({
      ok: true,
      data: {
        rawVideoUrl: rawVideoUrl, // Frontend akan mengirim ini ke Proxy
        cover: getDeepUrl(vData.cover) || getDeepUrl(vData.origin_cover) || null,
        author: authorName,
        stats: { views, likes, comments },
        music: {
          title: typeof rawMusic.title === 'string' ? rawMusic.title : 'Original Audio',
          author: musicAuthor,
          cover: getDeepUrl(rawMusic.cover),
          url: getDeepUrl(rawMusic.play_url) || getDeepUrl(rawMusic.url)
        },
        presets: safePresets
      }
    })

  } catch (error: any) {
    return NextResponse.json({ ok: false, error: error.message }, { status: 500 })
  }
}