'use client'

import { useState, useRef, useEffect } from 'react'
import {
  Search, X, Copy, ExternalLink, Music, Download, Info,
  Zap, ShieldCheck, Smartphone, ArrowRight, Menu, Loader2,
  Play, Pause, Volume2, VolumeX, Maximize, ArrowUpRight,
} from 'lucide-react'

type Item = { id: string; url: string; title?: string; author?: string; thumb?: string; platform?: string }
type FoundPreset = { url: string; title?: string; size?: string; author?: string; thumb?: string; source?: string }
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

// Pastikan handle hanya punya satu "@" (backend kadang sudah mengirim "@username").
const handle = (name?: string): string => `@${String(name ?? '').trim().replace(/^@+/, '')}`

// Player kustom: ukuran mengikuti skala asli video (bukan dipaksa 9:16),
// tombol pause / suara / fullscreen berbentuk bulat seperti desain referensi.
function VideoPlayer({
  src, poster, onRatio,
}: {
  src: string
  poster?: string
  onRatio?: (ratio: number) => void
}) {
  const wrapRef = useRef<HTMLDivElement>(null)
  const videoRef = useRef<HTMLVideoElement>(null)
  const [ratio, setRatio] = useState<number | null>(null)
  const [playing, setPlaying] = useState(false)
  const [muted, setMuted] = useState(false)
  const [progress, setProgress] = useState(0)

  const togglePlay = () => {
    const v = videoRef.current
    if (!v) return
    if (v.paused) v.play().catch(() => {})
    else v.pause()
  }

  const toggleMute = () => {
    const v = videoRef.current
    if (!v) return
    v.muted = !v.muted
    setMuted(v.muted)
  }

  const toggleFullscreen = () => {
    const el = wrapRef.current
    if (!el) return
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {})
    else el.requestFullscreen?.().catch(() => {})
  }

  const seek = (e: React.MouseEvent<HTMLDivElement>) => {
    const v = videoRef.current
    if (!v || !v.duration) return
    const rect = e.currentTarget.getBoundingClientRect()
    v.currentTime = ((e.clientX - rect.left) / rect.width) * v.duration
  }

  const circleBtn =
    'flex h-11 w-11 items-center justify-center rounded-full bg-black/60 text-white backdrop-blur-md transition-colors duration-150 hover:bg-black/80'

  return (
    <div
      ref={wrapRef}
      className="group relative mx-auto w-full overflow-hidden rounded-2xl border border-white/10 bg-black"
      style={{ aspectRatio: ratio ? String(ratio) : '16 / 9' }}
    >
      <video
        ref={videoRef}
        key={src}
        src={src}
        poster={poster || undefined}
        playsInline
        preload="metadata"
        onClick={togglePlay}
        onLoadedMetadata={(e) => {
          const v = e.currentTarget
          if (v.videoWidth && v.videoHeight) {
            const r = v.videoWidth / v.videoHeight
            setRatio(r)
            onRatio?.(r)
          }
        }}
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onVolumeChange={(e) => setMuted(e.currentTarget.muted)}
        onTimeUpdate={(e) => {
          const v = e.currentTarget
          setProgress(v.duration ? (v.currentTime / v.duration) * 100 : 0)
        }}
        className="h-full w-full cursor-pointer bg-black object-contain"
      >
        Browser Anda tidak mendukung video.
      </video>

      <button
        type="button"
        onClick={toggleFullscreen}
        aria-label="Layar penuh"
        className={`${circleBtn} absolute right-3 top-3`}
      >
        <Maximize className="h-[18px] w-[18px]" />
      </button>

      <div className="absolute bottom-4 left-3 flex items-center gap-2">
        <button
          type="button"
          onClick={togglePlay}
          aria-label={playing ? 'Jeda' : 'Putar'}
          className={circleBtn}
        >
          {playing ? <Pause className="h-[18px] w-[18px] fill-white" /> : <Play className="h-[18px] w-[18px] fill-white" />}
        </button>
        <button
          type="button"
          onClick={toggleMute}
          aria-label={muted ? 'Aktifkan suara' : 'Matikan suara'}
          className={circleBtn}
        >
          {muted ? <VolumeX className="h-[18px] w-[18px]" /> : <Volume2 className="h-[18px] w-[18px]" />}
        </button>
      </div>

      <div
        onClick={seek}
        className="absolute inset-x-0 bottom-0 h-2 cursor-pointer bg-white/10"
        role="progressbar"
        aria-valuenow={Math.round(progress)}
        aria-valuemin={0}
        aria-valuemax={100}
      >
        <div className="h-[3px] bg-emerald-400" style={{ width: `${progress}%` }} />
      </div>
    </div>
  )
}

// Ganti dengan link donasi kamu (Saweria, Trakteer, dll).
const DONASI_URL = 'https://zyxellvar.my.id'

const NAV_ITEMS = [
  { id: 'beranda', label: 'Beranda' },
  { id: 'fitur', label: 'Fitur' },
  { id: 'tentang', label: 'Tentang' },
  { id: 'faq', label: 'FAQ' },
  { id: 'kontak', label: 'Kontak' },
]

const FEATURES = [
  { icon: Zap, title: 'Pencarian Cepat', desc: 'Temukan preset yang kamu butuhkan dengan proses pencarian yang praktis.' },
  { icon: ShieldCheck, title: 'Aman & Terpercaya', desc: 'Nikmati pengalaman mencari preset dengan sistem yang dirancang untuk menjaga keamanan pengguna.' },
  { icon: Smartphone, title: 'Akses di Mana Saja', desc: 'Gunakan ZFinder dengan nyaman melalui berbagai perangkat.' },
]

// Catatan: angka di mockup awal (100% / 24/7 / Jutaan Pengguna) adalah contoh generik yang
// belum terverifikasi, jadi diganti dengan fakta produk yang memang benar — bukan metrik rekaan.
const STATS = [
  { value: 'Gratis', label: 'Tanpa biaya langganan' },
  { value: 'Real-time', label: 'Hasil pencarian langsung' },
  { value: '2 Platform', label: 'TikTok & Instagram' },
]

const FAQS = [
  { q: 'Apa itu ZFinder?', a: 'ZFinder adalah alat untuk menemukan link preset Alight Motion dari video TikTok atau Instagram, atau lewat judul lagu.' },
  { q: 'Platform apa saja yang didukung?', a: 'Saat ini ZFinder mendukung pencarian lewat link TikTok dan Instagram, serta pencarian berdasarkan judul lagu.' },
  { q: 'Apakah ZFinder berbayar?', a: 'Tidak. ZFinder bisa digunakan secara gratis.' },
  { q: 'Kenapa presetnya tidak ketemu?', a: 'Preset hanya bisa ditemukan kalau pembuat video mencantumkan link preset-nya di deskripsi atau komentar. Kalau nggak dicantumkan, ZFinder nggak bisa menampilkannya.' },
]

export default function HomePage() {
  const [tab, setTab] = useState<'video' | 'search'>('video')
  const [q, setQ] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const [searchResults, setSearchResults] = useState<Item[] | null>(null)
  const [videoResult, setVideoResult] = useState<{ video: VideoData, presets: FoundPreset[] } | null>(null)
  const [toast, setToast] = useState<string | null>(null)
  const [activeSection, setActiveSection] = useState('beranda')
  const [mobileNavOpen, setMobileNavOpen] = useState(false)
  const [videoRatio, setVideoRatio] = useState<number | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    const sections = NAV_ITEMS
      .map((n) => document.getElementById(n.id))
      .filter((el): el is HTMLElement => el !== null)
    if (sections.length === 0) return

    const observer = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) setActiveSection(entry.target.id)
        })
      },
      { rootMargin: '-35% 0px -55% 0px' }
    )
    sections.forEach((s) => observer.observe(s))
    return () => observer.disconnect()
  }, [])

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

  const focusSearch = () => {
    setMobileNavOpen(false)
    setTimeout(() => inputRef.current?.focus(), 450)
  }

  async function handleSearch(e: React.FormEvent) {
    e.preventDefault()
    const query = q.trim()
    if (!query) return

    setLoading(true)
    setError(null)
    setSearchResults(null)
    setVideoResult(null)
    setVideoRatio(null)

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

          // Label asal link: "Dari pemilik video" / "Dari komentar" (hanya tampil kalau backend mengirim info asalnya)
          const rawSource = String(p.source ?? p.from ?? p.origin ?? '').toLowerCase();
          let sourceLabel: string | undefined;
          if (/comment|komentar/.test(rawSource)) sourceLabel = 'Dari komentar';
          else if (/owner|author|caption|desc|pemilik/.test(rawSource)) sourceLabel = 'Dari pemilik video';

          return {
            url: String(p.url || ''),
            title: String(p.title || 'Alight Motion Preset'),
            size: p.size ? String(p.size) : undefined,
            author: pAuthorStr,
            thumb: getDeepUrl(p.thumb) || getDeepUrl(p.cover) || coverUrl,
            source: sourceLabel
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

  const hasResult = Boolean(searchResults || videoResult || error)

  return (
    <div className="min-h-screen bg-black text-white">
      {/* eslint-disable-next-line react/no-unknown-property */}
      <style>{`html { scroll-behavior: smooth; }`}</style>

      <header className="sticky top-0 z-40 border-b border-white/10 bg-black/90 backdrop-blur">
        <div className="mx-auto flex h-16 max-w-6xl items-center justify-between px-5">
          <a href="#beranda" className="flex items-center gap-2.5 text-[15px] font-semibold tracking-tight">
            <span className="flex h-8 w-8 items-center justify-center rounded-lg border border-white/10 bg-white/[0.06] text-sm font-bold">Z</span>
            ZFinder
          </a>

          <nav className="hidden items-center gap-7 text-sm md:flex">
            {NAV_ITEMS.map((item) => (
              <a
                key={item.id}
                href={`#${item.id}`}
                className={`transition-colors duration-150 ${
                  activeSection === item.id ? 'text-white' : 'text-white/50 hover:text-white'
                }`}
              >
                {item.label}
              </a>
            ))}
          </nav>

          <div className="flex items-center gap-2">
            <a
              href={DONASI_URL}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center rounded-full border border-white/15 bg-white/5 px-4 py-2 text-sm font-medium transition-colors duration-150 hover:bg-white/10"
            >
              Donasi
            </a>
            <button
              type="button"
              onClick={() => setMobileNavOpen((v) => !v)}
              aria-label="Buka menu"
              className="rounded-md p-2 text-white/70 hover:text-white md:hidden"
            >
              <Menu className="h-5 w-5" />
            </button>
          </div>
        </div>

        {mobileNavOpen && (
          <div className="border-t border-white/10 px-5 py-3 md:hidden">
            <nav className="flex flex-col gap-3 text-sm">
              {NAV_ITEMS.map((item) => (
                <a
                  key={item.id}
                  href={`#${item.id}`}
                  onClick={() => setMobileNavOpen(false)}
                  className={activeSection === item.id ? 'text-white' : 'text-white/50'}
                >
                  {item.label}
                </a>
              ))}
              <a href="#beranda" onClick={focusSearch} className="mt-1 inline-flex w-fit items-center gap-1.5 rounded-full border border-white/15 bg-white/5 px-4 py-2 font-medium">
                Mulai Sekarang <ArrowRight className="h-3.5 w-3.5" />
              </a>
            </nav>
          </div>
        )}
      </header>

      <main>
        <section id="beranda" className="relative overflow-hidden px-5 pb-16 pt-16 sm:pt-24">
          <svg className="pointer-events-none absolute inset-0 -z-10 h-full w-full opacity-[0.12]" aria-hidden="true">
            <circle cx="88%" cy="0%" r="340" stroke="white" strokeWidth="1" fill="none" />
            <circle cx="-5%" cy="70%" r="280" stroke="white" strokeWidth="1" fill="none" />
            <circle cx="50%" cy="0%" r="520" stroke="white" strokeWidth="1" fill="none" />
          </svg>

          <div className="relative mx-auto max-w-2xl text-center">
            <span className="inline-block rounded-full border border-white/15 bg-white/[0.04] px-4 py-1.5 text-xs text-white/70">
              ZFinder · Search Faster
            </span>

            <h1 className="mt-5 text-[32px] font-bold leading-[1.15] tracking-tight sm:text-[46px]">
              Cari Preset dengan Lebih Mudah
            </h1>
            <p className="mx-auto mt-4 max-w-md text-[15px] leading-relaxed text-white/55">
              ZFinder membantu kamu menemukan berbagai preset dengan cepat, mudah, dan tanpa ribet.
            </p>

            <div className="mt-8">
              <div className="mb-4 flex justify-center">
                <div className="inline-flex rounded-full border border-white/10 bg-white/[0.03] p-1 text-xs">
                  <button
                    type="button"
                    disabled={loading}
                    onClick={() => { setTab('video'); setError(null) }}
                    className={`rounded-full px-4 py-1.5 font-medium transition-colors duration-150 disabled:cursor-not-allowed disabled:opacity-50 ${
                      tab === 'video' ? 'bg-white text-black' : 'text-white/50 hover:text-white'
                    }`}
                  >
                    URL Video
                  </button>
                  <button
                    type="button"
                    disabled={loading}
                    onClick={() => { setTab('search'); setError(null) }}
                    className={`rounded-full px-4 py-1.5 font-medium transition-colors duration-150 disabled:cursor-not-allowed disabled:opacity-50 ${
                      tab === 'search' ? 'bg-white text-black' : 'text-white/50 hover:text-white'
                    }`}
                  >
                    Cari Preset
                  </button>
                </div>
              </div>

              <form
                onSubmit={handleSearch}
                className="mx-auto flex max-w-xl items-center rounded-full border border-white/15 bg-white/[0.04] py-1.5 pl-5 pr-1.5 transition-colors duration-150 focus-within:border-white/40"
              >
                <Search className="h-4 w-4 shrink-0 text-white/40" />
                <input
                  ref={inputRef}
                  id="search-input"
                  value={q}
                  onChange={(e) => setQ(e.target.value)}
                  placeholder={tab === 'video' ? 'Tempel link TikTok atau Instagram...' : 'Cari preset yang kamu inginkan...'}
                  aria-label={tab === 'video' ? 'Link video' : 'Judul lagu atau preset'}
                  disabled={loading}
                  className="w-full bg-transparent px-3 py-2.5 text-sm text-white placeholder-white/35 outline-none disabled:cursor-not-allowed disabled:opacity-50"
                  autoComplete="off"
                />
                {q && !loading && (
                  <button
                    type="button"
                    onClick={() => { setQ(''); inputRef.current?.focus() }}
                    aria-label="Hapus teks"
                    className="shrink-0 rounded-full p-1.5 text-white/40 transition-colors duration-150 hover:text-white"
                  >
                    <X className="h-4 w-4" />
                  </button>
                )}
                <button
                  type="submit"
                  disabled={loading || !q.trim()}
                  className="flex shrink-0 items-center gap-2 rounded-full bg-white px-5 py-2.5 text-sm font-semibold text-black transition-colors duration-150 hover:bg-white/90 disabled:cursor-not-allowed disabled:opacity-60"
                >
                  {loading ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" />
                      Mencari...
                    </>
                  ) : (
                    'Cari'
                  )}
                </button>
              </form>
            </div>
          </div>

          <div className="relative mx-auto mt-10 max-w-2xl text-left">
            {!loading && !hasResult && (
              <div className="border-t border-white/10 py-12 text-center">
                <p className="text-sm text-white/50">Tempel link video atau cari judul lagu untuk memulai.</p>
              </div>
            )}

            {error && (
              <div className="flex items-start gap-2.5 rounded-lg border border-red-500/20 bg-red-500/[0.05] px-4 py-3 text-sm text-red-400">
                <Info className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{error}</span>
              </div>
            )}

            {loading && (
              <div className="border-t border-white/10 py-10" role="status" aria-live="polite">
                <div className="mb-5 flex items-center justify-center gap-2 text-sm text-white/60">
                  <Loader2 className="h-4 w-4 animate-spin" />
                  <span>Mencari preset...</span>
                </div>
                <div className="animate-pulse space-y-3">
                  <div className="mx-auto h-44 w-full max-w-[220px] rounded-lg bg-white/[0.06]" />
                  <div className="mx-auto h-4 w-1/3 rounded bg-white/[0.06]" />
                  <div className="mx-auto h-4 w-1/2 rounded bg-white/[0.06]" />
                </div>
              </div>
            )}

            {videoResult && !loading && (
              <div className="border-t border-white/10 py-10">
                <div
                  className={`grid gap-8 ${
                    videoRatio && videoRatio > 1 ? '' : 'sm:grid-cols-[minmax(220px,300px)_1fr]'
                  }`}
                >
                  <div
                    className={`mx-auto w-full ${
                      videoRatio && videoRatio > 1 ? 'max-w-full' : 'max-w-[300px] sm:mx-0'
                    }`}
                  >
                    <VideoPlayer
                      src={videoResult.video.play as string}
                      poster={videoResult.video.cover}
                      onRatio={setVideoRatio}
                    />
                  </div>

                  <div className="space-y-5">
                    <div>
                      <p className="text-[15px] font-medium">{handle(videoResult.video.author)}</p>
                      <div className="mt-2 flex flex-wrap gap-x-5 gap-y-1 text-sm text-white/50">
                        <span>{safeNumber(videoResult.video.stats?.views)} dilihat</span>
                        <span>{safeNumber(videoResult.video.stats?.likes)} suka</span>
                        <span>{safeNumber(videoResult.video.stats?.comments)} komentar</span>
                      </div>
                    </div>

                    {videoResult.video.music && (
                      <div className="flex items-center gap-3 border-y border-white/10 py-3">
                        <div className="flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-md bg-white/[0.06]">
                          {videoResult.video.music.cover ? (
                            <img src={videoResult.video.music.cover} alt="" referrerPolicy="no-referrer" className="h-full w-full object-cover" />
                          ) : (
                            <Music className="h-4 w-4 text-white/50" />
                          )}
                        </div>
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-sm font-medium">{videoResult.video.music.title}</p>
                          <p className="truncate text-xs text-white/50">{videoResult.video.music.author}</p>
                        </div>
                        {videoResult.video.music.url && (
                          <a
                            href={videoResult.video.music.url}
                            target="_blank"
                            rel="noreferrer"
                            aria-label="Unduh audio"
                            className="shrink-0 rounded-md p-2 text-white/50 transition-colors duration-150 hover:bg-white/[0.06] hover:text-white"
                          >
                            <Download className="h-4 w-4" />
                          </a>
                        )}
                      </div>
                    )}

                    <div>
                      <div className="mb-3 flex items-baseline justify-between">
                        <h2 className="text-sm font-medium">Link preset</h2>
                        <span className="text-xs text-white/40">{videoResult.presets.length} ditemukan</span>
                      </div>

                      {videoResult.presets.length === 0 ? (
                        <p className="py-6 text-sm text-white/50">
                          Preset Alight Motion belum ditemukan untuk video ini. Coba link lain.
                        </p>
                      ) : (
                        <ul className="space-y-4">
                          {videoResult.presets.map((preset, idx) => (
                            <li
                              key={idx}
                              className="rounded-2xl border border-white/10 bg-white/[0.02] p-4 sm:p-5"
                            >
                              {(preset.size || preset.source === 'Dari pemilik video') && (
                                <div className="flex flex-wrap gap-2">
                                  {preset.size && (
                                    <span className="rounded-lg bg-white px-3 py-1.5 text-xs font-semibold text-black">
                                      {preset.size}
                                    </span>
                                  )}
                                  {preset.source === 'Dari pemilik video' && (
                                    <span className="rounded-lg border border-white/10 bg-white/[0.04] px-3 py-1.5 text-xs font-semibold text-white/90">
                                      {preset.source}
                                    </span>
                                  )}
                                </div>
                              )}

                              <p
                                className={`${
                                  preset.size || preset.source === 'Dari pemilik video' ? 'mt-4' : ''
                                } text-sm text-white/50`}
                              >
                                {handle(preset.author)}
                                {preset.source === 'Dari komentar' ? ` · ${preset.source}` : ''}
                              </p>

                              <p className="mt-3 break-all font-mono text-xs leading-relaxed text-white/50">
                                {preset.url}
                              </p>

                              <div className="mt-4 flex flex-wrap items-center gap-2.5">
                                <a
                                  href={preset.url}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="inline-flex items-center gap-2 rounded-full bg-white px-5 py-2.5 text-sm font-semibold text-black transition-colors duration-150 hover:bg-white/90"
                                >
                                  Buka preset <ArrowUpRight className="h-4 w-4" />
                                </a>
                                <button
                                  type="button"
                                  onClick={() => handleCopy(preset.url)}
                                  className="inline-flex items-center gap-2 rounded-full border border-white/15 bg-transparent px-5 py-2.5 text-sm font-semibold text-white transition-colors duration-150 hover:bg-white/10"
                                >
                                  <Copy className="h-4 w-4" /> Salin
                                </button>
                              </div>
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            )}

            {searchResults && !loading && (
              <div className="border-t border-white/10 py-10">
                <div className="mb-4 flex items-baseline justify-between">
                  <h2 className="text-sm font-medium">Hasil pencarian</h2>
                  <span className="text-xs text-white/40">{searchResults.length} video</span>
                </div>

                {searchResults.length === 0 ? (
                  <p className="py-6 text-sm text-white/50">Tidak ada hasil. Coba kata kunci lain.</p>
                ) : (
                  <ul className="divide-y divide-white/10">
                    {searchResults.map((item) => (
                      <li key={item.id} className="flex items-center gap-3 py-3">
                        <div className="h-14 w-14 shrink-0 overflow-hidden rounded-md bg-white/[0.06]">
                          {item.thumb && (
                            <img src={item.thumb} alt="" referrerPolicy="no-referrer" className="h-full w-full object-cover" />
                          )}
                        </div>
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-sm font-medium">{item.title}</p>
                          <p className="truncate text-xs text-white/50">{handle(item.author)} · {item.platform}</p>
                        </div>
                        <a
                          href={item.url}
                          target="_blank"
                          rel="noreferrer"
                          className="flex shrink-0 items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium text-white/60 transition-colors duration-150 hover:bg-white/[0.06] hover:text-white"
                        >
                          Buka <ExternalLink className="h-3.5 w-3.5" />
                        </a>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </div>
        </section>

        <section id="fitur" className="border-t border-white/10 px-5 py-16 sm:py-20">
          <div className="mx-auto max-w-5xl">
            <div className="grid gap-4 sm:grid-cols-3">
              {FEATURES.map((f) => (
                <div key={f.title} className="rounded-xl border border-white/10 bg-white/[0.02] p-6">
                  <div className="flex items-start justify-between">
                    <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-white/[0.06]">
                      <f.icon className="h-5 w-5 text-white" />
                    </div>
                    <ArrowRight className="h-4 w-4 text-white/25" aria-hidden="true" />
                  </div>
                  <h3 className="mt-5 text-base font-semibold">{f.title}</h3>
                  <p className="mt-1.5 text-sm leading-relaxed text-white/50">{f.desc}</p>
                </div>
              ))}
            </div>
          </div>
        </section>

        <section className="border-t border-white/10 px-5 py-12">
          <div className="mx-auto grid max-w-3xl grid-cols-3 divide-x divide-white/10 text-center">
            {STATS.map((s) => (
              <div key={s.label} className="px-2">
                <p className="text-xl font-bold sm:text-2xl">{s.value}</p>
                <p className="mt-1 text-xs text-white/50 sm:text-sm">{s.label}</p>
              </div>
            ))}
          </div>
        </section>

        <section id="tentang" className="border-t border-white/10 px-5 py-16 sm:py-20">
          <div className="mx-auto max-w-2xl text-center">
            <h2 className="text-2xl font-bold tracking-tight">Tentang ZFinder</h2>
            <p className="mt-4 text-[15px] leading-relaxed text-white/55">
              ZFinder dibuat untuk membantu kreator menemukan preset Alight Motion dengan cepat, tanpa harus
              bolak-balik scroll komentar atau tanya satu per satu ke pembuat video. Cukup tempel link videonya,
              atau cari lewat judul lagunya.
            </p>
          </div>
        </section>

        <section id="faq" className="border-t border-white/10 px-5 py-16 sm:py-20">
          <div className="mx-auto max-w-2xl">
            <h2 className="text-center text-2xl font-bold tracking-tight">Pertanyaan Umum</h2>
            <div className="mt-8 divide-y divide-white/10">
              {FAQS.map((item) => (
                <details key={item.q} className="group py-4">
                  <summary className="flex cursor-pointer list-none items-center justify-between text-[15px] font-medium">
                    {item.q}
                    <span className="ml-4 shrink-0 text-white/40 transition-transform duration-150 group-open:rotate-45">
                      +
                    </span>
                  </summary>
                  <p className="mt-2.5 text-sm leading-relaxed text-white/50">{item.a}</p>
                </details>
              ))}
            </div>
          </div>
        </section>

        <section id="kontak" className="border-t border-white/10 px-5 py-16 sm:py-20">
          <div className="mx-auto max-w-2xl text-center">
            <h2 className="text-2xl font-bold tracking-tight">Kontak</h2>
            <p className="mt-4 text-[15px] leading-relaxed text-white/55">
              Nemu bug atau punya saran buat ZFinder? Laporkan lewat whatsapp.
            </p>
            <a
              href="https://wa.me/zyxellcore"
              target="_blank"
              rel="noreferrer"
              className="mt-5 inline-flex items-center gap-1.5 rounded-full border border-white/15 bg-white/5 px-5 py-2.5 text-sm font-medium transition-colors duration-150 hover:bg-white/10"
            >
              whatsapp <ExternalLink className="h-3.5 w-3.5" />
            </a>
          </div>
        </section>
      </main>

      <footer className="border-t border-white/10 px-5 py-8">
        <div className="mx-auto max-w-6xl text-center text-xs text-white/40">
          ZFinder — preset finder untuk kreator Alight Motion.
        </div>
      </footer>

      {toast && (
        <div className="fixed bottom-5 left-1/2 z-50 flex -translate-x-1/2 items-center gap-3 rounded-lg border border-white/10 bg-[#161616] px-4 py-2.5 text-sm shadow-[0_4px_16px_rgba(0,0,0,0.4)]">
          <span>{toast}</span>
          <button onClick={() => setToast(null)} aria-label="Tutup notifikasi" className="text-white/40 transition-colors duration-150 hover:text-white">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}
    </div>
  )
}
