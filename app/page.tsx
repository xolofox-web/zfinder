'use client'

import { useState, useRef, useEffect } from 'react'
import Link from 'next/link'
import { Search, X, Play, Copy, Check, ExternalLink, Download, Heart, Eye, MessageCircle, Music } from 'lucide-react'

// --- Tipe Data Dinamis (Menyesuaikan respons API yang ada) ---
type Item = { id: string; url: string; title?: string; author?: string; thumb?: string; platform?: string }
type FoundPreset = { url: string; title?: string; type?: string; size?: string; source?: string; author?: string }
type VideoData = {
  play?: string; cover?: string; title?: string; author?: string;
  stats?: { views?: number; likes?: number; comments?: number };
  music?: { title: string; author: string; cover?: string; url?: string }
}

export default function HomePage() {
  const [tab, setTab] = useState<'video' | 'search'>('video')
  const [q, setQ] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  
  // Hasil Pencarian
  const [searchResults, setSearchResults] = useState<Item[] | null>(null)
  const [videoResult, setVideoResult] = useState<{ video: VideoData, author: string, presets: FoundPreset[] } | null>(null)

  // State untuk interaksi
  const [toast, setToast] = useState<string | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  const showToast = (msg: string) => {
    setToast(msg)
    setTimeout(() => setToast(null), 2500)
  }

  const handleCopy = (text: string) => {
    navigator.clipboard.writeText(text)
    showToast('URL berhasil disalin!')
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
        setSearchResults(json.items || [])
      } else {
        if (!/^https?:\/\//i.test(query)) throw new Error('Masukkan URL yang valid (http/https)')
        const res = await fetch(`/api/find?url=${encodeURIComponent(query)}`)
        const json = await res.json()
        if (!res.ok || !json.ok) throw new Error(json.error || 'Gagal mengekstrak video')
        
        // Simulasi mapping data statistik jika API belum menyediakannya secara bawaan
        // (Kita gunakan data asli dari API, fallback ke undefined jika kosong)
        const vData = json.video || {}
        setVideoResult({
          video: {
            play: vData.play || vData.hdplay || vData.play_addr || vData.url || null,
            cover: vData.cover || vData.origin_cover || null,
            title: vData.title || 'Video TikTok',
            author: json.author || vData.author || 'Unknown',
            stats: vData.stats || { views: vData.play_count, likes: vData.digg_count, comments: vData.comment_count },
            music: vData.music || { title: 'Original Audio', author: json.author || 'Unknown' }
          },
          author: json.author || '',
          presets: json.presets || []
        })
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Terjadi kesalahan sistem')
    } finally {
      setLoading(false)
    }
  }

  // Helper untuk link render
  const getRenderUrl = (presetUrl: string) => {
    return `https://am.izzxd.my.id/player/preset?xml=${encodeURIComponent(presetUrl)}`
  }

  return (
    <div className="mx-auto max-w-xl animate-fade-in space-y-8">
      
      {/* Toast Notification */}
      {toast && (
        <div className="fixed top-20 left-1/2 z-50 animate-toast rounded-full border border-accent/20 bg-surface px-4 py-2 text-sm text-accent shadow-lg">
          {toast}
        </div>
      )}

      {/* Hero Section */}
      <header className="space-y-2 text-center">
        <h1 className="text-3xl font-extrabold tracking-tight">AMFinder</h1>
        <p className="text-sm text-muted">
          Ekstrak preset Alight Motion langsung dari tautan video TikTok atau Instagram.
        </p>
      </header>

      {/* Tabs */}
      <div className="relative flex rounded-lg border border-border bg-surface p-1">
        <div 
          className={`absolute top-1 bottom-1 w-[calc(50%-4px)] rounded-md bg-border transition-transform duration-300 ease-in-out ${tab === 'video' ? 'translate-x-0' : 'translate-x-[calc(100%+4px)]'}`}
        />
        <button
          onClick={() => { setTab('video'); setError(null); }}
          className={`relative z-10 flex-1 rounded-md py-2 text-sm font-medium transition-colors ${tab === 'video' ? 'text-primary' : 'text-muted hover:text-primary'}`}
        >
          URL Video
        </button>
        <button
          onClick={() => { setTab('search'); setError(null); }}
          className={`relative z-10 flex-1 rounded-md py-2 text-sm font-medium transition-colors ${tab === 'search' ? 'text-primary' : 'text-muted hover:text-primary'}`}
        >
          Cari Preset
        </button>
      </div>

      {/* Form Pencarian */}
      <form onSubmit={handleSearch} className="space-y-3">
        <div className="relative flex items-center">
          <Search className="absolute left-3.5 h-4 w-4 text-muted" />
          <input
            ref={inputRef}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder={tab === 'video' ? 'Tempel link TikTok / IG...' : 'Ketik nama preset...'}
            className="w-full rounded-xl border border-border bg-surface py-3.5 pl-10 pr-10 text-sm text-primary placeholder-muted outline-none transition-colors focus:border-accent focus:ring-1 focus:ring-accent"
            autoComplete="off"
          />
          {q && (
            <button 
              type="button" 
              onClick={() => { setQ(''); inputRef.current?.focus(); }}
              className="absolute right-3 rounded-full p-1 text-muted hover:bg-border hover:text-primary"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>
        <button
          type="submit"
          disabled={loading || !q.trim()}
          className="flex w-full items-center justify-center gap-2 rounded-xl bg-accent py-3.5 text-sm font-bold text-black transition-all hover:brightness-110 active:scale-[0.98] disabled:opacity-50"
        >
          {loading ? (
            <span className="flex items-center gap-2">
              <span className="h-4 w-4 animate-spin rounded-full border-2 border-black border-t-transparent" />
              Memproses...
            </span>
          ) : (
            'Ekstrak Sekarang'
          )}
        </button>
      </form>

      {/* Error State */}
      {error && (
        <div className="rounded-xl border border-red-900/50 bg-red-950/20 p-4 text-center text-sm text-red-400">
          {error}
        </div>
      )}

      {/* Skeleton Loading */}
      {loading && (
        <div className="space-y-4 animate-pulse">
          <div className="h-48 rounded-xl bg-surface" />
          <div className="h-20 rounded-xl bg-surface" />
          <div className="h-20 rounded-xl bg-surface" />
        </div>
      )}

      {/* ================= HASIL EKSTRAK VIDEO ================= */}
      {videoResult && !loading && (
        <div className="space-y-6 animate-fade-in">
          
          {/* Video Player */}
          {videoResult.video.play ? (
            <div className="overflow-hidden rounded-xl border border-border bg-black">
              <video 
                src={videoResult.video.play} 
                poster={videoResult.video.cover || undefined}
                controls 
                playsInline
                className="aspect-video w-full object-contain"
              >
                Browser Anda tidak mendukung pemutar video.
              </video>
            </div>
          ) : (
            <div className="rounded-xl border border-border bg-surface p-6 text-center text-sm text-muted">
              Video preview tidak tersedia dari server.
            </div>
          )}

          {/* Info Video (Stats) */}
          <div className="rounded-xl border border-border bg-surface p-4">
            <h2 className="mb-3 text-sm font-semibold">Informasi Video</h2>
            <p className="mb-4 line-clamp-2 text-sm text-muted">{videoResult.video.title}</p>
            
            <div className="grid grid-cols-3 gap-2 text-center">
              <div className="rounded-lg bg-bg p-2">
                <Eye className="mx-auto mb-1 h-4 w-4 text-muted" />
                <span className="text-xs font-medium">{videoResult.video.stats?.views?.toLocaleString() || '—'}</span>
                <p className="text-[10px] text-muted">Views</p>
              </div>
              <div className="rounded-lg bg-bg p-2">
                <Heart className="mx-auto mb-1 h-4 w-4 text-muted" />
                <span className="text-xs font-medium">{videoResult.video.stats?.likes?.toLocaleString() || '—'}</span>
                <p className="text-[10px] text-muted">Likes</p>
              </div>
              <div className="rounded-lg bg-bg p-2">
                <MessageCircle className="mx-auto mb-1 h-4 w-4 text-muted" />
                <span className="text-xs font-medium">{videoResult.video.stats?.comments?.toLocaleString() || '—'}</span>
                <p className="text-[10px] text-muted">Komentar</p>
              </div>
            </div>
          </div>

          {/* Audio Card */}
          {videoResult.video.music && (
            <div className="flex items-center gap-4 rounded-xl border border-border bg-surface p-4">
              <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-lg bg-border">
                <Music className="h-6 w-6 text-accent" />
              </div>
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium">{videoResult.video.music.title}</p>
                <p className="truncate text-xs text-muted">{videoResult.video.music.author}</p>
              </div>
              {videoResult.video.music.url && (
                <a href={videoResult.video.music.url} target="_blank" rel="noreferrer" className="shrink-0 rounded-full bg-accent/10 p-2 text-accent hover:bg-accent hover:text-black transition-colors">
                  <Download className="h-4 w-4" />
                </a>
              )}
            </div>
          )}

          {/* Preset Links */}
          <div className="space-y-3">
            <h2 className="text-sm font-semibold">Preset Ditemukan ({videoResult.presets.length})</h2>
            {videoResult.presets.length === 0 ? (
              <div className="rounded-xl border border-border border-dashed bg-surface p-8 text-center text-sm text-muted">
                Tidak ada preset yang ditemukan pada video ini.
              </div>
            ) : (
              videoResult.presets.map((preset, idx) => (
                <div key={idx} className="overflow-hidden rounded-xl border border-border bg-surface">
                  <div className="flex flex-col sm:flex-row">
                    {/* Thumbnail */}
                    <div className="h-32 w-full bg-border sm:h-auto sm:w-32 shrink-0 overflow-hidden relative">
                       {/* Menggunakan cover video sebagai placeholder thumbnail preset */}
                      {videoResult.video.cover ? (
                        <img src={videoResult.video.cover} alt="Preset" className="h-full w-full object-cover" />
                      ) : (
                        <div className="flex h-full items-center justify-center text-xs text-muted">No Image</div>
                      )}
                      <div className="absolute top-2 left-2 rounded bg-black/60 px-1.5 py-0.5 text-[10px] text-white backdrop-blur">
                        {preset.type || 'XML'}
                      </div>
                    </div>

                    {/* Details */}
                    <div className="flex flex-1 flex-col justify-between p-4">
                      <div>
                        <h3 className="text-sm font-semibold leading-tight truncate">{preset.title || 'Alight Motion Preset'}</h3>
                        <p className="mt-1 truncate text-xs text-muted">Sumber: {preset.source || videoResult.author}</p>
                        <p className="mt-1 text-xs text-muted">Ukuran: {preset.size || 'Unknown'}</p>
                      </div>

                      {/* Actions */}
                      <div className="mt-4 flex flex-wrap items-center gap-2">
                        <a 
                          href={preset.url} 
                          target="_blank" 
                          rel="noreferrer"
                          className="flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-primary py-2 text-xs font-semibold text-black transition-colors hover:bg-zinc-200"
                        >
                          <ExternalLink className="h-3.5 w-3.5" /> Buka
                        </a>
                        <button 
                          onClick={() => handleCopy(preset.url)}
                          className="flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-border bg-surface py-2 text-xs font-semibold text-primary transition-colors hover:bg-border"
                        >
                          <Copy className="h-3.5 w-3.5" /> Salin
                        </button>
                        <a 
                          href={getRenderUrl(preset.url)}
                          target="_blank"
                          rel="noreferrer"
                          className="flex w-full items-center justify-center gap-1.5 rounded-lg bg-accent/10 py-2 text-xs font-semibold text-accent transition-colors hover:bg-accent hover:text-black sm:w-auto sm:px-4"
                        >
                          <Play className="h-3.5 w-3.5" /> Render
                        </a>
                      </div>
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
          <h2 className="text-sm font-semibold">Hasil Pencarian ({searchResults.length})</h2>
          {searchResults.length === 0 ? (
            <div className="rounded-xl border border-border border-dashed bg-surface p-8 text-center text-sm text-muted">
              Tidak ada hasil. Coba kata kunci lain.
            </div>
          ) : (
            searchResults.map((item) => (
              <div key={item.id} className="flex gap-3 rounded-xl border border-border bg-surface p-3">
                {item.thumb ? (
                  <img src={item.thumb} alt="" className="h-16 w-16 shrink-0 rounded-lg object-cover" />
                ) : (
                  <div className="flex h-16 w-16 shrink-0 items-center justify-center rounded-lg bg-bg text-xs text-muted">No Img</div>
                )}
                <div className="flex min-w-0 flex-1 flex-col justify-between">
                  <div>
                    <h3 className="truncate text-sm font-medium">{item.title || 'Tanpa Judul'}</h3>
                    <p className="truncate text-xs text-muted">@{item.author || 'anonim'} · {item.platform}</p>
                  </div>
                  <div className="flex gap-2 mt-2">
                    <a href={item.url} target="_blank" rel="noreferrer" className="rounded bg-border px-3 py-1 text-[11px] font-medium hover:bg-accent hover:text-black transition-colors">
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