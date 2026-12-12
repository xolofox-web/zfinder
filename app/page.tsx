'use client'

import { useState } from 'react'
import Link from 'next/link'
import { Search, X, Play, Copy, ExternalLink, Heart, Eye, MessageCircle, Music, Download } from 'lucide-react'

// Tipe data tetap sama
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
  
  const [searchResults, setSearchResults] = useState<Item[] | null>(null)
  const [videoResult, setVideoResult] = useState<{ video: VideoData, author: string, presets: FoundPreset[] } | null>(null)
  const [toast, setToast] = useState<string | null>(null)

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
        
        const vData = json.video || {}
        setVideoResult({
          video: {
            play: vData.play || vData.hdplay || vData.play_addr || vData.url || null,
            cover: vData.cover || vData.origin_cover || null,
            title: vData.title || 'Video',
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

  const getRenderUrl = (presetUrl: string) => {
    return `https://am.izzxd.my.id/player/preset?xml=${encodeURIComponent(presetUrl)}`
  }

  return (
    // Latar belakang utama sangat gelap, konten di tengah
    <div className="flex min-h-screen flex-col items-center bg-[#080808] px-4 py-12 font-sans text-white">
      
      {toast && (
        <div className="fixed top-20 left-1/2 z-50 animate-toast rounded-full border border-[#00D99A]/20 bg-[#101010] px-5 py-2 text-sm text-[#00D99A] shadow-lg">
          {toast}
        </div>
      )}

      {/* Bagian Hero: Judul Besar & Deskripsi (Meniru referensi) */}
      <div className="w-full max-w-2xl text-center">
        <h1 className="text-4xl font-extrabold tracking-tight text-white sm:text-5xl">
          Preset Finder
        </h1>
        <p className="mx-auto mt-4 max-w-lg text-base text-[#999999]">
          Cari link preset Alight Motion. Tempel link TikTok, Instagram, atau ketik judul lagunya.
        </p>
      </div>

      {/* Area Input Utama (Lebih lebar dan lapang) */}
      <div className="mt-10 w-full max-w-2xl">
        <form onSubmit={handleSearch} className="relative">
          <div className="relative flex items-center rounded-xl border border-[#252525] bg-[#101010] p-1 transition-colors focus-within:border-[#00D99A] focus-within:ring-1 focus-within:ring-[#00D99A]">
            <Search className="ml-4 h-5 w-5 text-[#666]" />
            <input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder={tab === 'video' ? 'Tempel link TikTok / IG di sini...' : 'Ketik judul lagu atau nama preset...'}
              className="w-full bg-transparent px-3 py-4 text-base text-white placeholder-[#666] outline-none"
              autoComplete="off"
            />
            {q && (
              <button 
                type="button" 
                onClick={() => setQ('')}
                className="mr-2 rounded-full p-2 text-[#666] hover:bg-[#252525] hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            )}
          </div>
          
          {/* Tombol Pencarian (Full width, hijau) */}
          <button
            type="submit"
            disabled={loading || !q.trim()}
            className="mt-3 flex w-full items-center justify-center gap-2 rounded-xl bg-[#00D99A] py-4 text-base font-bold text-black transition-all hover:brightness-110 active:scale-[0.98] disabled:opacity-50"
          >
            {loading ? (
              <span className="flex items-center gap-2">
                <span className="h-5 w-5 animate-spin rounded-full border-2 border-black border-t-transparent" />
                Mencari...
              </span>
            ) : (
              'Cari Sekarang'
            )}
          </button>
        </form>

        {/* Tab Switch (Diletakkan di bawah input agar lebih minimalis) */}
        <div className="mt-6 flex justify-center gap-6 text-sm">
          <button
            onClick={() => setTab('video')}
            className={`pb-2 font-medium transition-colors ${tab === 'video' ? 'border-b-2 border-[#00D99A] text-white' : 'text-[#666] hover:text-[#999]'}`}
          >
            URL Video
          </button>
          <button
            onClick={() => setTab('search')}
            className={`pb-2 font-medium transition-colors ${tab === 'search' ? 'border-b-2 border-[#00D99A] text-white' : 'text-[#666] hover:text-[#999]'}`}
          >
            Cari Preset
          </button>
        </div>
      </div>

      {/* Area Hasil (Ditampilkan di bawah dengan jarak yang cukup) */}
      <div className="mt-12 w-full max-w-2xl">
        {/* Error State */}
        {error && (
          <div className="rounded-xl border border-red-900/50 bg-red-950/20 p-4 text-center text-sm text-red-400">
            {error}
          </div>
        )}

        {/* Loading Skeleton */}
        {loading && (
          <div className="space-y-4 animate-pulse">
            <div className="h-48 rounded-xl bg-[#101010]" />
            <div className="h-24 rounded-xl bg-[#101010]" />
          </div>
        )}

        {/* ================= HASIL EKSTRAK VIDEO ================= */}
        {videoResult && !loading && (
          <div className="space-y-6 animate-fade-in">
            {/* Video Player */}
            {videoResult.video.play ? (
              <div className="overflow-hidden rounded-xl border border-[#252525] bg-black">
                <video 
                  src={videoResult.video.play} 
                  poster={videoResult.video.cover || undefined}
                  controls 
                  playsInline
                  className="aspect-video w-full object-contain"
                />
              </div>
            ) : (
              <div className="rounded-xl border border-[#252525] bg-[#101010] p-6 text-center text-sm text-[#999]">
                Video preview tidak tersedia.
              </div>
            )}

            {/* Info Video */}
            <div className="rounded-xl border border-[#252525] bg-[#101010] p-5">
              <h2 className="mb-2 text-sm font-semibold text-white">Informasi Video</h2>
              <p className="mb-4 line-clamp-2 text-sm text-[#999]">{videoResult.video.title}</p>
              
              <div className="grid grid-cols-3 gap-3 text-center">
                <div className="rounded-lg bg-[#080808] p-3">
                  <Eye className="mx-auto mb-1 h-4 w-4 text-[#666]" />
                  <span className="text-sm font-medium text-white">{videoResult.video.stats?.views?.toLocaleString() || '—'}</span>
                  <p className="text-[10px] text-[#666]">Views</p>
                </div>
                <div className="rounded-lg bg-[#080808] p-3">
                  <Heart className="mx-auto mb-1 h-4 w-4 text-[#666]" />
                  <span className="text-sm font-medium text-white">{videoResult.video.stats?.likes?.toLocaleString() || '—'}</span>
                  <p className="text-[10px] text-[#666]">Likes</p>
                </div>
                <div className="rounded-lg bg-[#080808] p-3">
                  <MessageCircle className="mx-auto mb-1 h-4 w-4 text-[#666]" />
                  <span className="text-sm font-medium text-white">{videoResult.video.stats?.comments?.toLocaleString() || '—'}</span>
                  <p className="text-[10px] text-[#666]">Komentar</p>
                </div>
              </div>
            </div>

            {/* Audio Card */}
            {videoResult.video.music && (
              <div className="flex items-center gap-4 rounded-xl border border-[#252525] bg-[#101010] p-4">
                <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-lg bg-[#252525]">
                  <Music className="h-6 w-6 text-[#00D99A]" />
                </div>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium text-white">{videoResult.video.music.title}</p>
                  <p className="truncate text-xs text-[#999]">{videoResult.video.music.author}</p>
                </div>
                {videoResult.video.music.url && (
                  <a href={videoResult.video.music.url} target="_blank" rel="noreferrer" className="shrink-0 rounded-full bg-[#00D99A]/10 p-2 text-[#00D99A] hover:bg-[#00D99A] hover:text-black transition-colors">
                    <Download className="h-4 w-4" />
                  </a>
                )}
              </div>
            )}

            {/* Preset Links */}
            <div className="space-y-3">
              <h2 className="text-sm font-semibold text-white">Preset Ditemukan ({videoResult.presets.length})</h2>
              {videoResult.presets.length === 0 ? (
                <div className="rounded-xl border border-[#252525] border-dashed bg-[#101010] p-8 text-center text-sm text-[#999]">
                  Tidak ada preset yang ditemukan.
                </div>
              ) : (
                videoResult.presets.map((preset, idx) => (
                  <div key={idx} className="overflow-hidden rounded-xl border border-[#252525] bg-[#101010]">
                    <div className="flex flex-col sm:flex-row">
                      <div className="relative h-32 w-full bg-[#252525] sm:h-auto sm:w-32 shrink-0">
                        {videoResult.video.cover ? (
                          <img src={videoResult.video.cover} alt="Preset" className="h-full w-full object-cover" />
                        ) : (
                          <div className="flex h-full items-center justify-center text-xs text-[#666]">No Image</div>
                        )}
                        <div className="absolute top-2 left-2 rounded bg-black/60 px-1.5 py-0.5 text-[10px] text-white backdrop-blur">
                          {preset.type || 'XML'}
                        </div>
                      </div>
                      <div className="flex flex-1 flex-col justify-between p-4">
                        <div>
                          <h3 className="text-sm font-semibold leading-tight truncate text-white">{preset.title || 'Alight Motion Preset'}</h3>
                          <p className="mt-1 truncate text-xs text-[#999]">Sumber: {preset.source || videoResult.author}</p>
                          <p className="mt-1 text-xs text-[#999]">Ukuran: {preset.size || 'Unknown'}</p>
                        </div>
                        <div className="mt-4 flex flex-wrap items-center gap-2">
                          <a href={preset.url} target="_blank" rel="noreferrer" className="flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-white py-2 text-xs font-semibold text-black hover:bg-gray-200">
                            <ExternalLink className="h-3.5 w-3.5" /> Buka
                          </a>
                          <button onClick={() => handleCopy(preset.url)} className="flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-[#252525] bg-[#101010] py-2 text-xs font-semibold text-white hover:bg-[#252525]">
                            <Copy className="h-3.5 w-3.5" /> Salin
                          </button>
                          <a href={getRenderUrl(preset.url)} target="_blank" rel="noreferrer" className="flex w-full items-center justify-center gap-1.5 rounded-lg bg-[#00D99A]/10 py-2 text-xs font-semibold text-[#00D99A] hover:bg-[#00D99A] hover:text-black sm:w-auto sm:px-4">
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
            <h2 className="text-sm font-semibold text-white">Hasil Pencarian ({searchResults.length})</h2>
            {searchResults.length === 0 ? (
              <div className="rounded-xl border border-[#252525] border-dashed bg-[#101010] p-8 text-center text-sm text-[#999]">
                Tidak ada hasil. Coba kata kunci lain.
              </div>
            ) : (
              searchResults.map((item) => (
                <div key={item.id} className="flex gap-3 rounded-xl border border-[#252525] bg-[#101010] p-3">
                  {item.thumb ? (
                    <img src={item.thumb} alt="" className="h-16 w-16 shrink-0 rounded-lg object-cover" />
                  ) : (
                    <div className="flex h-16 w-16 shrink-0 items-center justify-center rounded-lg bg-[#080808] text-xs text-[#666]">No Img</div>
                  )}
                  <div className="flex min-w-0 flex-1 flex-col justify-between">
                    <div>
                      <h3 className="truncate text-sm font-medium text-white">{item.title || 'Tanpa Judul'}</h3>
                      <p className="truncate text-xs text-[#999]">@{item.author || 'anonim'} · {item.platform}</p>
                    </div>
                    <div className="flex gap-2 mt-2">
                      <a href={item.url} target="_blank" rel="noreferrer" className="rounded bg-[#252525] px-3 py-1 text-[11px] font-medium text-white hover:bg-[#00D99A] hover:text-black transition-colors">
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
    </div>
  )
}