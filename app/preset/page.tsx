'use client'

import { Suspense, useEffect, useState } from 'react'
import { useSearchParams } from 'next/navigation'
import { Copy, Check, Image as ImageIcon } from 'lucide-react'

type Media = { uri: string; filename: string; title: string; type: string; url?: string }
type Preset = {
  ok: boolean; target: string; name: string; title: string;
  resolution: string | null; fps: number | null; durationSec: number | null;
  imageSlots: string[]; audioList: { src: string; url: string }[]; media: Media[];
}

function decodeHTML(str: string) {
  if (typeof window === 'undefined') return str
  const doc = new DOMParser().parseFromString(str, 'text/html')
  return doc.documentElement.textContent || str
}

function Content() {
  const params = useSearchParams()
  const target = params.get('url') || ''
  const [data, setData] = useState<Preset | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [copied, setCopied] = useState(false)
  const [previewImg, setPreviewImg] = useState<string | null>(null)

  useEffect(() => {
    if (!target) { setError('Parameter URL tidak ditemukan.'); setLoading(false); return }
    let alive = true
    ;(async () => {
      try {
        const r = await fetch(`/api/preset?url=${encodeURIComponent(target)}`)
        const j = await r.json()
        if (!r.ok || !j.ok) throw new Error(j.error || 'Gagal memuat preset')
        if (alive) setData(j)
      } catch (e) {
        if (alive) setError(e instanceof Error ? e.message : 'Terjadi kesalahan')
      } finally {
        if (alive) setLoading(false)
      }
    })()
    return () => { alive = false }
  }, [target])

  const copyUrl = () => {
    navigator.clipboard.writeText(target)
    setCopied(true)
    setTimeout(() => setCopied(false), 2000)
  }

  if (loading) {
    return (
      <div className="mx-auto max-w-2xl space-y-4 pt-4 animate-pulse">
        <div className="h-8 w-2/3 rounded-lg bg-[#101010]" />
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {[1,2,3,4].map(i => <div key={i} className="h-16 rounded-xl bg-[#101010]" />)}
        </div>
        <div className="h-48 rounded-xl bg-[#101010]" />
      </div>
    )
  }

  if (error) {
    return (
      <div className="mx-auto max-w-2xl pt-10 text-center">
        <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-red-950/30 text-xl">⚠️</div>
        <h2 className="mt-4 text-lg font-medium text-white">Gagal Memuat Preset</h2>
        <p className="mt-1 text-sm text-red-400">{error}</p>
        <a href="/" className="mt-6 inline-block rounded-lg bg-[#101010] border border-[#252525] px-6 py-2 text-sm text-white hover:bg-[#252525]">Kembali</a>
      </div>
    )
  }

  if (!data) return null

  return (
    <div className="mx-auto max-w-2xl animate-fade-in space-y-8 pb-12 pt-4">
      <header className="space-y-3 text-center sm:text-left">
        <h1 className="text-2xl font-bold leading-tight text-white md:text-3xl">
          {decodeHTML(data.title || data.name)}
        </h1>
        <div className="flex flex-wrap items-center justify-center sm:justify-start gap-3">
          <span className="max-w-[250px] truncate rounded-md border border-[#252525] bg-[#101010] px-2 py-1 text-xs text-[#999]">{data.target}</span>
          <button onClick={copyUrl} className="flex items-center gap-1.5 text-xs font-semibold text-[#00D99A] hover:underline">
            {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
            {copied ? 'Tersalin!' : 'Salin URL'}
          </button>
        </div>
      </header>

      {/* Info Grid */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {[
          { label: 'Resolusi', val: data.resolution || '—' },
          { label: 'FPS', val: String(data.fps || '—') },
          { label: 'Durasi', val: data.durationSec ? `${data.durationSec}s` : '—' },
          { label: 'Slots', val: String(data.imageSlots.length) },
        ].map((stat, i) => (
          <div key={i} className="rounded-xl border border-[#252525] bg-[#101010] p-3">
            <p className="text-[10px] uppercase tracking-wider text-[#999]">{stat.label}</p>
            <p className="mt-1 text-sm font-bold text-white">{stat.val}</p>
          </div>
        ))}
      </div>

      {/* Image Grid */}
      {data.imageSlots.length > 0 && (
        <section className="space-y-3">
          <h2 className="text-sm font-semibold text-white">Slot Gambar</h2>
          <div className="grid grid-cols-3 gap-2 sm:grid-cols-4">
            {data.imageSlots.map((slot, i) => {
              const media = data.media.find(m => m.uri === slot || m.filename === slot)
              const src = media?.url ? `/api/media?url=${encodeURIComponent(media.url)}` : null
              return (
                <button
                  key={i}
                  onClick={() => src && setPreviewImg(src)}
                  className="group relative aspect-square overflow-hidden rounded-xl border border-[#252525] bg-[#101010]"
                >
                  {src ? (
                    <img src={src} alt={`Slot ${i+1}`} className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-110" />
                  ) : (
                    <div className="flex h-full items-center justify-center text-[#666]"><ImageIcon className="h-6 w-6" /></div>
                  )}
                  <div className="absolute inset-0 bg-black/40 opacity-0 transition-opacity group-hover:opacity-100 flex items-center justify-center">
                    <span className="text-xs font-medium text-white">Lihat</span>
                  </div>
                </button>
              )
            })}
          </div>
        </section>
      )}

      {/* Audio Player */}
      {data.audioList.length > 0 && (
        <section className="space-y-3">
          <h2 className="text-sm font-semibold text-white">Audio</h2>
          {data.audioList.map((a, i) => (
            <div key={i} className="rounded-xl border border-[#252525] bg-[#101010] p-3">
              <p className="mb-2 truncate text-xs text-[#999]">{a.src}</p>
              <audio controls src={a.url} className="w-full h-10" />
            </div>
          ))}
        </section>
      )}

      {/* Image Preview Modal */}
      {previewImg && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/90 p-4 backdrop-blur-sm" onClick={() => setPreviewImg(null)}>
          <div className="relative max-h-full max-w-3xl overflow-hidden rounded-xl">
            <img src={previewImg} alt="Preview" className="max-h-[85vh] w-auto object-contain" />
            <button className="absolute top-2 right-2 flex h-8 w-8 items-center justify-center rounded-full bg-black/50 text-white backdrop-blur hover:bg-black">✕</button>
          </div>
        </div>
      )}
    </div>
  )
}

export default function PresetPage() {
  return (
    <Suspense fallback={<div className="h-40 animate-pulse rounded-xl bg-[#101010]" />}>
      <Content />
    </Suspense>
  )
}