'use client'

import { useState, useRef } from 'react'
import { Search, X, Copy, Check, ExternalLink, Heart, Eye, MessageCircle, Music, Download, Link as LinkIcon } from 'lucide-react'

// Tipe Data
type Item = { id: string; url: string; title?: string; author?: string; thumb?: string; platform?: string }
type FoundPreset = { url: string; title?: string; size?: string; author?: string; thumb?: string }
type VideoData = {
  play?: string; cover?: string; title?: string; author?: string;
  stats?: { views?: number | string; likes?: number | string; comments?: number | string };
  music?: { title: string; author: string; cover?: string; url?: string }
}

// ============================================================================
// FUNGSI EKSTRAKSI DATA SUPER AMAN (Membaca semua format API TikTok)
// ============================================================================
const extractUrl = (obj: any): string | undefined => {
  if (!obj) return undefined;
  if (typeof obj === 'string' && obj.startsWith('http')) return obj;
  if (Array.isArray(obj) && obj.length > 0) return extractUrl(obj[0]);
  if (obj.url_list && Array.isArray(obj.url_list) && obj.url_list.length > 0) return obj.url_list[0];
  if (obj.url && typeof obj.url === 'string') return obj.url;
  if (obj.play && typeof obj.play === 'string') return obj.play;
  return undefined;
}

const extractNumber = (obj: any): number | string => {
  if (obj === undefined || obj === null || obj === '') return '-';
  const n = Number(obj);
  return isNaN(n) ? '-' : n;
}

const formatNumber = (num: number | string): string => {
  if (num === '-') return '-';
  return Number(num).toLocaleString('id-ID');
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
    setTimeout(() => setToast(null), 2500)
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
          thumb: extractUrl(it.thumb) || extractUrl(it.cover),
          platform: String(it.platform || 'TikTok')
        })) : []
        
        setSearchResults(safeItems)
      } else {
        if (!/^https?:\/\//i.test(query)) throw new Error('Masukkan URL yang valid (http/https)')
        const res = await fetch(`/api/find?url=${encodeURIComponent(query)}`)
        const json = await res.json()
        if (!res.ok || !json.ok) throw new Error(json.error || 'Gagal mengekstrak video')
        
        // Ekstraksi Data Video
        const vData = json.video || {};
        const rawStats = vData.stats || vData.statistics || {};
        const rawAuthor = json.author || vData.author || {};
        const rawMusic = vData.music || {};

        // URL Video (Cari yang paling dalam/valid)
        const videoUrl = extractUrl(vData.play) || extractUrl(vData.hdplay) || extractUrl(vData.play_addr) || extractUrl(vData.download_addr) || extractUrl(vData);
        const coverUrl = extractUrl(vData.cover) || extractUrl(vData.origin_cover) || extractUrl(vData.dynamic_cover);

        // Author
        let authorName = 'Unknown';
        if (typeof rawAuthor === 'string') authorName = rawAuthor;
        else if (rawAuthor.unique_id) authorName = String(rawAuthor.unique_id);
        else if (rawAuthor.uniqueId) authorName = String(rawAuthor.uniqueId);
        else if (rawAuthor.nickname) authorName = String(rawAuthor.nickname);

        // Statistik
        const views = extractNumber(rawStats.play_count || rawStats.views || vData.play_count);
        const likes = extractNumber(rawStats.digg_count || rawStats.likes || vData.digg_count);
        const comments = extractNumber(rawStats.comment_count || rawStats.comments || vData.comment_count);

        // Musik
        let musicAuthorStr = authorName;
        if (rawMusic.author && typeof rawMusic.author === 'object') {
          musicAuthorStr = String(rawMusic.author.unique_id || rawMusic.author.nickname || authorName);
        } else if (rawMusic.author) {
          musicAuthorStr = String(rawMusic.author);
        }

        // Presets
        const safePresets: FoundPreset[] = (Array.isArray(json.presets) ? json.presets : []).map((p: any) => {
          const pAuthor = p.author || {};
          let pAuthorStr = authorName;
          if (typeof pAuthor === 'string') pAuthorStr = pAuthor;
          else if (pAuthor.unique_id) pAuthorStr = String(pAuthor.unique_id);

          return {
            url: String(p.url || ''),
            title: String(p.title || 'Alight Motion Preset'),
            size: String(p.size || 'Unknown Size'),
            author: pAuthorStr,
            thumb: extractUrl(p.thumb) || extractUrl(p.cover) || coverUrl 
          }
        });

        setVideoResult({
          video: {
            play: videoUrl,
            cover: coverUrl,
            title: typeof vData.title === 'string' ? vData.title : 'Video TikTok',
            author: authorName,
            stats: { views, likes, comments },
            music: {
              title: typeof rawMusic.title === 'string' ? rawMusic.title : 'Original Audio',
              author: musicAuthorStr,
              cover: extractUrl(rawMusic.cover),
              url: extractUrl(rawMusic.play_url) || extractUrl(rawMusic.url)
            }
          },
          presets: safePresets
        })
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
        <div className="fixed top-20 left-1/2 z-50 animate-toast rounded-full border border-[#00D99A]/20 bg-[#111] px-5 py-2 text-sm text-[#00D99A] shadow-lg">
          {toast}
        </div>
      )}

      {/* Hero Section (Tanpa Donasi) */}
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

      {/* Search Component */}
      <div className="space-y-4">
        <div className="inline-flex rounded-lg border border-[rgba(255,255,255,0.09)] bg-[#111] p-1">
          <button
            onClick={() => { setTab('video'); setError(null); }}
            className={`flex items-center gap-2 rounded-md px-4 py-2 text-xs font-semibold transition-all ${tab === 'video' ? 'bg-[#1c1c1c] text-[#F5F5F5] shadow-sm' : 'text-[#929292] hover:text-[#F5F5F5]'}`}
          >
            <LinkIcon className="h-3.5 w-3.5" /> URL Video
          </button>
          <button
            onClick={() => { setTab('search'); setError(null); }}
            className={`flex items-center gap-2 rounded-md px-4 py-2 text-xs font-semibold transition-all ${tab === 'search' ? 'bg-[#1c1c1c] text-[#F5F5F5] shadow-sm' : 'text-[#929292] hover:text-[#F5F5F5]'}`}
          >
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
              <button 
                type="button" 
                onClick={() => { setQ(''); inputRef.current?.focus(); }}
                className="absolute right-3 rounded-full p-1 text-[#929292] hover:bg-[#1c1c1c] hover:text-[#F5F5F5]"
              >
                <X className="h-4 w-4" />
              </button>
            )}
          </div>
          <button
            type="submit"
            disabled={loading || !q.trim()}
            className="flex w-full items-center justify-center gap-2 rounded-xl bg-white py-3.5 text-sm font-bold text-black transition-all hover:bg-gray-200 active:scale-[0.98] disabled:opacity-50"
          >
            {loading ? (
              <span className="flex items-center gap-2">
                <span className="h-4 w-4 animate-spin rounded-full border-2 border-black border-t-transparent" />
                Memproses...
              </span>
            ) : (
              'Cari Link Preset'
            )}
          </button>
        </form>
      </div>

      {/* Empty State */}
      {!loading && !searchResults && !videoResult && !error && (
        <div className="flex flex-col items-center justify-center rounded-xl border border-[rgba(255,255,255,0.09)] bg-[#111] py-16 text-center">
          <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-full bg-[#1c1c1c]">
            <Search className="h-6 w-6 text-[#929292]" />
          </div>
          <h3 className="text-sm font-semibold text-[#F5F5F5]">Hasilnya muncul di sini</h3>
          <p className="mt-1 text-xs text-[#929292]">Tempel link video atau cari lewat judul lagu buat mulai.</p>
        </div>
      )}

      {/* Error State */}
      {error && (
        <div className="rounded-xl border border-red-900/50 bg-red-950/20 p-4 text-center text-sm text-red-400">
          {error}
        </div>
      )}

      {/* Loading Skeleton */}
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

      {/* ================= HASIL EKSTRAK VIDEO ================= */}
      {videoResult && !loading && (
        <div className="space-y-6 animate-fade-in">
          
          {/* Video Preview */}
          <div className="mx-auto max-w-[280px]">
            {videoResult.video.play ? (
              <div className="overflow-hidden rounded-xl border border-[rgba(255,255,255,0.09)] bg-black relative">
                <video 
                  key={videoResult.video.play} // Force reload if URL changes
                  src={videoResult.video.play} 
                  poster={videoResult.video.cover || undefined}
                  controls 
                  playsInline
                  preload="metadata"
                  className="aspect-[9/16] w-full object-cover"
                >
                  Browser Anda tidak mendukung video.
                </video>
              </div>
            ) : (
              <div className="rounded-xl border border-[rgba(255,255,255,0.09)] bg-[#111] p-6 text-center text-xs text-[#929292]">
                Video preview tidak tersedia dari server. API gagal mengembalikan URL video.
              </div>
            )}
          </div>

          {/* Informasi Video (Grid) */}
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
              <p className="text-sm font-bold text-[#F5F5F5]">{formatNumber(videoResult.video.stats?.comments || '-')}</p>
            </div>
            <div className="rounded-xl border border-[rgba(255,255,255,0.09)] bg-[#111] p-3">
              <div className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-[#929292] mb-1">
                <Eye className="h-3 w-3" /> <span>Views</span>
              </div>
              <p className="text-sm font-bold text-[#F5F5F5]">{formatNumber(videoResult.video.stats?.views || '-')}</p>
            </div>
            <div className="rounded-xl border border-[rgba(255,255,255,0.09)] bg-[#111] p-3">
              <div className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-[#929292] mb-1">
                <Heart className="h-3 w-3" /> <span>Likes</span>
              </div>
              <p className="text-sm font-bold text-[#F5F5F5]">{formatNumber(videoResult.video.stats?.likes || '-')}</p>
            </div>
          </div>

          {/* Status Komentar */}
          {videoResult.video.stats?.comments && videoResult.video.stats.comments !== '-' && (
            <div className="inline-flex items-center gap-1.5 rounded-full border border-[#00D99A]/30 bg-[#00D99A]/10 px-3 py-1 text-[10px] font-medium text-[#00D99A]">
              <Check className="h-3 w-3" /> {videoResult.video.stats.comments} komentar sudah dicek
            </div>
          )}

          {/* Audio Card */}
          {videoResult.video.music && (
            <div className="flex items-center gap-3 rounded-xl border border-[rgba(255,255,255,0.09)] bg-[#111] p-3">
              <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-lg bg-[#1c1c1c] overflow-hidden">
                {videoResult.video.music.cover ? (
                  <img 
                    src={videoResult.video.music.cover} 
                    alt="Cover" 
                    referrerPolicy="no-referrer" // Mencegah blokir gambar dari TikTok
                    className="h-full w-full object-cover" 
                  />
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

          {/* Link Preset Section */}
          <div className="space-y-3">
            <h2 className="text-sm font-bold text-[#F5F5F5] flex items-center gap-2">
              Link preset <span className="rounded bg-[#1c1c1c] px-2 py-0.5 text-[10px] text-[#929292]">{videoResult.presets.length}</span>
            </h2>
            
            {videoResult.presets.length === 0 ? (
              <div className="rounded-xl border border-[rgba(255,255,255,0.09)] border-dashed bg-[#111] p-8 text-center text-sm text-[#929292]">
                Tidak ada preset yang ditemukan pada video ini.
              </div>
            ) : (
              videoResult.presets.map((preset, idx) => (
                <div key={idx} className="overflow-hidden rounded-xl border border-[rgba(255,255,255,0.09)] bg-[#111]">
                  <div className="p-4">
                    <div className="flex gap-3">
                      {/* Thumbnail Preset */}
                      <div className="h-14 w-14 shrink-0 overflow-hidden rounded-lg bg-[#1c1c1c]">
                        {preset.thumb ? (
                          <img 
                            src={preset.thumb} 
                            alt="Preset" 
                            referrerPolicy="no-referrer"
                            className="h-full w-full object-cover" 
                          />
                        ) : (
                          <div className="flex h-full items-center justify-center text-[10px] text-[#666]">No Img</div>
                        )}
                      </div>
                      
                      {/* Info */}
                      <div className="flex-1 min-w-0">
                        <h3 className="truncate text-sm font-bold text-[#F5F5F5]">{preset.title}</h3>
                        <div className="mt-1 flex flex-wrap items-center gap-2 text-[10px] text-[#929292]">
                          <span className="rounded bg-[#1c1c1c] px-1.5 py-0.5">{preset.size}</span>
                          <span>Dari pemilik video</span>
                        </div>
                        <p className="mt-1 truncate text-xs text-[#929292]">@{preset.author}</p>
                      </div>
                    </div>

                    {/* Actions */}
                    <div className="mt-4 flex items-center gap-2">
                      <a 
                        href={preset.url} 
                        target="_blank" 
                        rel="noreferrer"
                        className="flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-white py-2 text-xs font-bold text-black transition-colors hover:bg-gray-200"
                      >
                        <ExternalLink className="h-3.5 w-3.5" /> Buka Preset
                      </a>
                      <button 
                        onClick={() => handleCopy(preset.url)}
                        className="flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-[rgba(255,255,255,0.09)] bg-[#111] py-2 text-xs font-semibold text-[#F5F5F5] transition-colors hover:bg-[#1c1c1c]"
                      >
                        <Copy className="h-3.5 w-3.5" /> Salin Link
                      </button>
                    </div>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {/* ================= HASIL PENCARIAN KATA KUNCI ================= */}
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