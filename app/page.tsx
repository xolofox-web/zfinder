'use client'

import { useState, useRef } from 'react'
import { Search, X, Copy, Check, ExternalLink, Heart, Eye, MessageCircle, Music, Download, Link as LinkIcon, Info } from 'lucide-react'

type Item = { id: string; url: string; title?: string; author?: string; thumb?: string; platform?: string }
type FoundPreset = { url: string; title?: string; size?: string; author?: string; thumb?: string }
type VideoData = {
  play?: string; cover?: string; title?: string; author?: string;
  stats?: { views?: number | string; likes?: number | string; comments?: number | string };
  music?: { title: string; author: string; cover?: string; url?: string }
}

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

const safeNumber = (val: any): string => {
  if (val === undefined || val === null || val === '' || Number(val) === 0) return '-';
  const num = Number(val);
  return isNaN(num) ? '-' : num.toLocaleString('id-ID');
}

export default function HomePage() {
  const [tab, setTab] = useState<'video' | 'search'>('video')
  const [q, setQ] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  
  const [searchResults, setSearchResults] = useState<Item[] | null>(null)
  const [videoResult, setVideoResult] = useState<{ video: VideoData, presets: FoundPreset[] } | null>(null)
  const [toast, setToast] = useState<string | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  const showToast = (msg: string) => {
    setToast(msg)
    setTimeout(() => setToast(null), 3500)
  }

  const handleCopy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text)
      showToast('Link berhasil disalin!')
    } catch (err) {
      showToast('Gagal menyalin link')
    }
  }

  async function handleSearch(e: React.FormEvent) {
    e.preventDefault()
    const query = q.trim()
    if (!query) return

    setLoading(true)
    setError(null)
    setSearchResults(null)
    setVideoResult(null)

    try {
      if (tab === 'search') {
        const res = await fetch(`/api/search?q=${encodeURIComponent(query)}`)
        const json = await res.json()
        if (!res.ok || !json.ok) throw new Error(json.error || 'Gagal mencari preset')
        
        const safeItems: Item[] = Array.isArray(json.items) ? json.items.map((it: any) => ({
          id: String(it.id || it.aweme_id || Math.random()),
          url: String(it.url || it.share_url || ''),
          title: typeof it.title === 'string' ? it.title : 'Tanpa Judul',
          author: typeof it.author === 'object' && it.author !== null ? String(it.author.uniqueId || it.author.unique_id || 'Anonim') : String(it.author || 'Anonim'),
          thumb: getDeepUrl(it.thumb) || getDeepUrl(it.cover) || getDeepUrl(it.origin_cover),
          platform: String(it.platform || 'TikTok')
        })) : []
        
        setSearchResults(safeItems)
        if (safeItems.length === 0) showToast('Tidak ada hasil pencarian.')
      } else {
        if (!/^https?:\/\//i.test(query)) throw new Error('Masukkan URL yang valid (http/https)')
        
        const res = await fetch(`/api/find?url=${encodeURIComponent(query)}`)
        const json = await res.json()
        
        if (!res.ok || !json.ok) throw new Error(json.error || 'Gagal mengekstrak video')
        
        // Backend bisa balikin bentuk baru (field di level atas) atau bentuk lama (dibungkus "data").
        // Digabung di sini biar frontend nggak gampang jebol lagi kalau bentuk respons berubah.
        const dataWrap = json.data || {};
        const vData = json.video || dataWrap.video || {};

        const videoUrl = 
            getDeepUrl(vData.play) || 
            getDeepUrl(vData.hdplay) || 
            getDeepUrl(vData.play_addr) || 
            getDeepUrl(vData.download_addr) || 
            getDeepUrl(vData) || 
            getDeepUrl(json.play) ||
            getDeepUrl(dataWrap.rawVideoUrl) ||
            getDeepUrl(dataWrap.play);

        if (!videoUrl) {
            throw new Error('Server API gagal mengambil link video. Coba link lain atau beberapa saat lagi.');
        }

        const coverUrl = 
            getDeepUrl(vData.cover) || 
            getDeepUrl(vData.origin_cover) || 
            getDeepUrl(vData.dynamic_cover) ||
            getDeepUrl(dataWrap.cover);

        const rawAuthor = json.author || vData.author || dataWrap.author || {};
        let authorName = 'Unknown';
        if (typeof rawAuthor === 'string') authorName = rawAuthor;
        else if (rawAuthor.unique_id) authorName = String(rawAuthor.unique_id);
        else if (rawAuthor.uniqueId) authorName = String(rawAuthor.uniqueId);
        else if (rawAuthor.nickname) authorName = String(rawAuthor.nickname);

        const s = vData.stats || vData.statistics || json.stats || dataWrap.stats || {};
        const views = s.play_count ?? s.views ?? vData.play_count ?? 0;
        const likes = s.digg_count ?? s.likes ?? vData.digg_count ?? 0;
        const comments = s.comment_count ?? s.comments ?? vData.comment_count ?? 0;

        const rawMusic = vData.music || json.music || dataWrap.music || {};
        let musicAuthor = authorName;
        if (rawMusic.author) {
            musicAuthor = typeof rawMusic.author === 'object' 
                ? (rawMusic.author.unique_id || rawMusic.author.nickname || authorName)
                : String(rawMusic.author);
        }

        const presetsSource: any[] = Array.isArray(json.presets)
            ? json.presets
            : (Array.isArray(dataWrap.presets) ? dataWrap.presets : []);

        const safePresets: FoundPreset[] = presetsSource.map((p: any) => {
          const pAuthor = p.author || {};
          let pAuthorStr = authorName;
          if (typeof pAuthor === 'string') pAuthorStr = pAuthor;
          else if (pAuthor.unique_id) pAuthorStr = String(pAuthor.unique_id);

          return {
            url: String(p.url || ''),
            title: String(p.title || 'Alight Motion Preset'),
            size: String(p.size || 'Unknown'),
            author: pAuthorStr,
            thumb: getDeepUrl(p.thumb) || getDeepUrl(p.cover) || coverUrl 
          }
        });

        // --- PERUBAHAN: Gunakan Proxy URL ---
        const proxiedVideoUrl = `/api/video-proxy?url=${encodeURIComponent(videoUrl)}`;

        setVideoResult({
          video: {
            play: proxiedVideoUrl, // <-- URL Video sekarang menggunakan proxy
            cover: coverUrl,
            title: typeof vData.title === 'string' ? vData.title : 'Video TikTok',
            author: authorName,
            stats: { views, likes, comments },
            music: {
              title: typeof rawMusic.title === 'string' ? rawMusic.title : 'Original Audio',
              author: musicAuthor,
              cover: getDeepUrl(rawMusic.cover),
              url: getDeepUrl(rawMusic.play_url) || getDeepUrl(rawMusic.url)
            }
          },
          presets: safePresets
        })

        if (safePresets.length === 0) {
          showToast('Preset tidak ditemukan pada video ini.')
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Terjadi kesalahan sistem')
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className="mx-auto max-w-2xl animate-fade-in space-y-8 pt-4 pb-12">
      
      {toast && (
        <div className="fixed top-4 right-4 z-[100] flex w-[calc(100vw-2rem)] max-w-sm animate-slide-in-right items-start gap-3 rounded-xl border border-[rgba(255,255,255,0.1)] bg-[#111]/95 p-4 shadow-[0_8px_30px_rgb(0,0,0,0.5)] backdrop-blur-md sm:w-auto">
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[#00D99A]/10 text-[#00D99A]">
            <Info className="h-4 w-4" />
          </div>
          <div className="flex flex-col gap-1 pr-6">
            <h4 className="text-sm font-semibold text-[#F5F5F5]">Informasi</h4>
            <p className="text-xs text-[#929292] leading-relaxed">{toast}</p>
          </div>
          <button onClick={() => setToast(null)} className="absolute right-3 top-3 rounded-full p-1 text-[#666] transition-colors hover:bg-[#222] hover:text-[#F5F5F5]">
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      <header className="space-y-3">
        <div className="inline-block rounded-full border border-[#00D99A]/30 bg-[#00D99A]/10 px-3 py-1 text-[10px] font-bold tracking-widest text-[#00D99A] uppercase">
          Preset Finder
        </div>
        <h1 className="text-3xl font-extrabold tracking-tight text-[#F5F5F5] sm:text-4xl">
          Cari Link Preset Alight Motion
        </h1>
        <p className="text-sm text-[#929292] max-w-lg leading-relaxed">
          Tempel link TikTok, YouTube, atau Instagram, atau ketik judul lagunya.
        </p>
      </header>

      <div className="space-y-4">
        <div className="inline-flex rounded-lg border border-[rgba(255,255,255,0.09)] bg-[#111] p-1">
          <button onClick={() => { setTab('video'); setError(null); }} className={`flex items-center gap-2 rounded-md px-4 py-2 text-xs font-semibold transition-all ${tab === 'video' ? 'bg-[#1c1c1c] text-[#F5F5F5] shadow-sm' : 'text-[#929292] hover:text-[#F5F5F5]'}`}>
            <LinkIcon className="h-3.5 w-3.5" /> URL Video
          </button>
          <button onClick={() => { setTab('search'); setError(null); }} className={`flex items-center gap-2 rounded-md px-4 py-2 text-xs font-semibold transition-all ${tab === 'search' ? 'bg-[#1c1c1c] text-[#F5F5F5] shadow-sm' : 'text-[#929292] hover:text-[#F5F5F5]'}`}>
            <Search className="h-3.5 w-3.5" /> Cari Preset
          </button>
        </div>

        <form onSubmit={handleSearch} className="space-y-3">
          <div className="relative flex items-center">
            {tab === 'video' ? <LinkIcon className="absolute left-4 h-4 w-4 text-[#929292]" /> : <Search className="absolute left-4 h-4 w-4 text-[#929292]" />}
            <input
              ref={inputRef}
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder={tab === 'video' ? 'https://vt.tiktok.com/...' : 'Ketik judul lagu atau nama preset...'}
              className="w-full rounded-xl border border-[rgba(255,255,255,0.09)] bg-[#111] py-3.5 pl-11 pr-10 text-sm text-[#F5F5F5] placeholder-[#666] outline-none transition-colors focus:border-[#00D99A] focus:ring-1 focus:ring-[#00D99A]"
              autoComplete="off"
            />
            {q && (
              <button type="button" onClick={() => { setQ(''); inputRef.current?.focus(); }} className="absolute right-3 rounded-full p-1 text-[#929292] hover:bg-[#1c1c1c] hover:text-[#F5F5F5]">
                <X className="h-4 w-4" />
              </button>
            )}
          </div>
          <button type="submit" disabled={loading || !q.trim()} className="flex w-full items-center justify-center gap-2 rounded-xl bg-white py-3.5 text-sm font-bold text-black transition-all hover:bg-gray-200 active:scale-[0.98] disabled:opacity-50">
            {loading ? <span className="flex items-center gap-2"><span className="h-4 w-4 animate-spin rounded-full border-2 border-black border-t-transparent" /> Memproses...</span> : 'Cari Link Preset'}
          </button>
        </form>
      </div>

      {!loading && !searchResults && !videoResult && !error && (
        <div className="flex flex-col items-center justify-center rounded-xl border border-[rgba(255,255,255,0.09)] bg-[#111] py-16 text-center">
          <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-full bg-[#1c1c1c]">
            <Search className="h-6 w-6 text-[#929292]" />
          </div>
          <h3 className="text-sm font-semibold text-[#F5F5F5]">Hasilnya muncul di sini</h3>
          <p className="mt-1 text-xs text-[#929292]">Tempel link video atau cari lewat judul lagu buat mulai.</p>
        </div>
      )}

      {error && (
        <div className="rounded-xl border border-red-900/50 bg-red-950/20 p-4 text-center text-sm text-red-400">
          {error}
        </div>
      )}

      {loading && (
        <div className="space-y-4 animate-pulse">
          <div className="aspect-[9/16] max-w-[280px] mx-auto rounded-xl bg-[#111]" />
          <div className="grid grid-cols-2 gap-3">
            <div className="h-20 rounded-xl bg-[#111]" />
            <div className="h-20 rounded-xl bg-[#111]" />
            <div className="h-20 rounded-xl bg-[#111]" />
            <div className="h-20 rounded-xl bg-[#111]" />
          </div>
        </div>
      )}

      {videoResult && !loading && (
        <div className="space-y-6 animate-fade-in">
          
          <div className="mx-auto max-w-[280px]">
            <div className="overflow-hidden rounded-xl border border-[rgba(255,255,255,0.09)] bg-black relative">
                <video 
                  key={videoResult.video.play}
                  src={videoResult.video.play as string} 
                  poster={(videoResult.video.cover || '') as string}
                  controls 
                  playsInline
                  preload="metadata"
                  className="aspect-[9/16] w-full object-cover"
                >
                  Browser Anda tidak mendukung video.
                </video>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="rounded-xl border border-[rgba(255,255,255,0.09)] bg-[#111] p-3">
              <div className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-[#929292] mb-1">
                <span>Akun</span>
              </div>
              <p className="truncate text-sm font-bold text-[#F5F5F5]">@{videoResult.video.author}</p>
            </div>
            <div className="rounded-xl border border-[rgba(255,255,255,0.09)] bg-[#111] p-3">
              <div className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-[#929292] mb-1">
                <MessageCircle className="h-3 w-3" /> <span>Komentar</span>
              </div>
              <p className="text-sm font-bold text-[#F5F5F5]">{safeNumber(videoResult.video.stats?.comments)}</p>
            </div>
            <div className="rounded-xl border border-[rgba(255,255,255,0.09)] bg-[#111] p-3">
              <div className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-[#929292] mb-1">
                <Eye className="h-3 w-3" /> <span>Views</span>
              </div>
              <p className="text-sm font-bold text-[#F5F5F5]">{safeNumber(videoResult.video.stats?.views)}</p>
            </div>
            <div className="rounded-xl border border-[rgba(255,255,255,0.09)] bg-[#111] p-3">
              <div className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-[#929292] mb-1">
                <Heart className="h-3 w-3" /> <span>Likes</span>
              </div>
              <p className="text-sm font-bold text-[#F5F5F5]">{safeNumber(videoResult.video.stats?.likes)}</p>
            </div>
          </div>

          {Number(videoResult.video.stats?.comments || 0) > 0 && (
            <div className="inline-flex items-center gap-1.5 rounded-full border border-[#00D99A]/30 bg-[#00D99A]/10 px-3 py-1 text-[10px] font-medium text-[#00D99A]">
              <Check className="h-3 w-3" /> {videoResult.video.stats?.comments} komentar sudah dicek
            </div>
          )}

          {videoResult.video.music && (
            <div className="flex items-center gap-3 rounded-xl border border-[rgba(255,255,255,0.09)] bg-[#111] p-3">
              <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-lg bg-[#1c1c1c] overflow-hidden">
                {videoResult.video.music.cover ? (
                  <img src={videoResult.video.music.cover} alt="Cover" referrerPolicy="no-referrer" className="h-full w-full object-cover" />
                ) : (
                  <Music className="h-5 w-5 text-[#00D99A]" />
                )}
              </div>
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-semibold text-[#F5F5F5]">{videoResult.video.music.title}</p>
                <p className="truncate text-xs text-[#929292]">{videoResult.video.music.author}</p>
              </div>
              {videoResult.video.music.url && (
                <a href={videoResult.video.music.url} target="_blank" rel="noreferrer" className="shrink-0 rounded-full bg-white p-2 text-black transition-colors hover:bg-gray-200">
                  <Download className="h-4 w-4" />
                </a>
              )}
            </div>
          )}

          <div className="space-y-3">
            <h2 className="text-sm font-bold text-[#F5F5F5] flex items-center gap-2">
              Link preset <span className="rounded-md bg-[#1c1c1c] px-2 py-0.5 text-[10px] text-[#929292]">{videoResult.presets.length}</span>
            </h2>
            
            {videoResult.presets.length === 0 ? (
              
              <div className="flex flex-col items-center justify-center rounded-xl border border-[rgba(255,255,255,0.09)] bg-[#111] px-6 py-12 text-center">
                <Info className="h-6 w-6 text-[#F5F5F5] mb-4" />
                <h3 className="text-sm font-bold text-[#F5F5F5] mb-2">Presetnya nggak ketemu</h3>
                <p className="max-w-xs text-xs text-[#929292] leading-relaxed">
                  Preset Alight Motion belum ditemukan. Coba gunakan kata kunci lain atau periksa kembali nama preset yang kamu cari. Pastikan preset tersedia sebelum melakukan pencarian ulang.
                </p>
              </div>

            ) : (
              videoResult.presets.map((preset, idx) => (
                <div key={idx} className="flex flex-col gap-3 rounded-xl border border-[rgba(255,255,255,0.09)] bg-[#111] p-4">
                  <div className="flex items-center gap-3">
                    <div className="h-16 w-16 shrink-0 overflow-hidden rounded-lg bg-[#1c1c1c]">
                      {preset.thumb ? (
                        <img src={preset.thumb} alt="Preset" referrerPolicy="no-referrer" className="h-full w-full object-cover" />
                      ) : (
                        <div className="flex h-full items-center justify-center text-[10px] text-[#666]">No Img</div>
                      )}
                    </div>
                    <div className="flex flex-col gap-1">
                      <h3 className="text-sm font-bold text-[#F5F5F5]">{preset.title}</h3>
                      <div className="flex items-center gap-2">
                        <span className="rounded-md bg-[#1c1c1c] px-2 py-0.5 text-[10px] font-semibold text-[#F5F5F5]">
                          {preset.size}
                        </span>
                        <span className="rounded-md border border-[rgba(255,255,255,0.09)] px-2 py-0.5 text-[10px] text-[#929292]">
                          Dari pemilik video
                        </span>
                      </div>
                    </div>
                  </div>

                  <div className="text-xs text-[#929292]">
                    @{preset.author} · Dari komentar
                  </div>

                  <div className="break-all font-mono text-[10px] leading-relaxed text-[#666] line-clamp-2">
                    {preset.url}
                  </div>

                  <div className="mt-1 flex items-center gap-2">
                    <a 
                      href={preset.url} 
                      target="_blank" 
                      rel="noreferrer"
                      className="flex items-center justify-center gap-1.5 rounded-lg bg-white px-5 py-2.5 text-xs font-bold text-black transition-colors hover:bg-gray-200"
                    >
                      Buka preset <ExternalLink className="h-3.5 w-3.5" />
                    </a>
                    <button 
                      onClick={() => handleCopy(preset.url)}
                      className="flex items-center justify-center gap-1.5 rounded-lg border border-[rgba(255,255,255,0.09)] bg-transparent px-5 py-2.5 text-xs font-semibold text-[#F5F5F5] transition-colors hover:bg-[#1c1c1c]"
                    >
                      <Copy className="h-3.5 w-3.5" /> Salin
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>

        </div>
      )}

      {searchResults && !loading && (
        <div className="space-y-3 animate-fade-in">
          <h2 className="text-sm font-bold text-[#F5F5F5]">Hasil Pencarian ({searchResults.length})</h2>
          {searchResults.length === 0 ? (
            <div className="rounded-xl border border-[rgba(255,255,255,0.09)] border-dashed bg-[#111] p-8 text-center text-sm text-[#929292]">
              Tidak ada hasil. Coba kata kunci lain.
            </div>
          ) : (
            searchResults.map((item) => (
              <div key={item.id} className="flex gap-3 rounded-xl border border-[rgba(255,255,255,0.09)] bg-[#111] p-3">
                {item.thumb ? (
                  <img src={item.thumb} alt="" referrerPolicy="no-referrer" className="h-16 w-16 shrink-0 rounded-lg object-cover" />
                ) : (
                  <div className="flex h-16 w-16 shrink-0 items-center justify-center rounded-lg bg-[#1c1c1c] text-xs text-[#666]">No Img</div>
                )}
                <div className="flex min-w-0 flex-1 flex-col justify-between">
                  <div>
                    <h3 className="truncate text-sm font-semibold text-[#F5F5F5]">{item.title}</h3>
                    <p className="truncate text-xs text-[#929292]">@{item.author} · {item.platform}</p>
                  </div>
                  <div className="flex gap-2 mt-2">
                    <a href={item.url} target="_blank" rel="noreferrer" className="rounded-lg bg-[#1c1c1c] px-3 py-1 text-[11px] font-medium text-[#F5F5F5] hover:bg-[#2a2a2a] transition-colors">
                      Buka Video
                    </a>
                  </div>
                </div>
              </div>
            ))
          )}
        </div>
      )}
    </div>
  )
}