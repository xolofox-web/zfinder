'use client'

import { Suspense, useEffect, useState } from 'react'
import { useSearchParams } from 'next/navigation'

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
  const [previewImg, setPreviewImg] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    if (!target) {
      setError('Parameter URL tidak ditemukan.')
      setLoading(false)
      return
    }
    let alive = true
    ;(async () => {
      try {
        const r = await fetch(`/api/preset?url=${encodeURIComponent(target)}`)
        const j = await r.json()
        if (!r.ok || !j.ok) throw new Error(j.error || 'Gagal memuat data preset')
        if (alive) setData(j)
      } catch (e) {
        if (alive) setError(e instanceof Error ? e.message : 'Terjadi kesalahan')
      } finally {
        if (alive) setLoading(false)
      }
    })()
    return () => { alive = false }
  }, [target])

  const copyToClipboard = (text: string) => {
    navigator.clipboard.writeText(text)
    setCopied(true)
    setTimeout(() => setCopied(false), 2000)
  }

  if (loading) {
    return (
      <div className="mx-auto max-w-2xl space-y-6 pt-4">
        <div className="h-8 w-3/4 animate-pulse rounded-lg bg-surface" />
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {[1,2,3,4].map(i => <div key={i} className="h-20 animate-pulse rounded-xl bg-surface" />)}
        </div>
        <div className="h-64 animate-pulse rounded-xl bg-surface" />
      </div>
    )
  }

  if (error) {
    return (
      <div className="mx-auto max-w-2xl space-y-4 pt-10 text-center">
        <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-red-950/30 text-xl">⚠️</div>
        <h2 className="text-lg font-medium text-primary">Gagal Memuat Preset</h2>
        <p className="text-sm text-red-400">{error}</p>
        <a href="/" className="inline-block rounded-lg bg-surface px-4 py-2 text-sm text-primary hover:bg-border">Kembali</a>
      </div>
    )
  }

  if (!data) return null

  return (
    <div className="mx-auto max-w-2xl animate-fade-up space-y-8 pb-12">
      {/* Header */}
      <header className="space-y-3">
        <h1 className="text-2xl font-bold leading-tight tracking-tight text-primary md:text-3xl">
          {decodeHTML(data.title || data.name)}
        </h1>
        <div className="flex items-center gap-2">
          <span className="truncate rounded bg-surface px-2 py-1 text-xs text-muted max-w-[200px] sm:max-w-xs">{data.target}</span>
          <button 
            onClick={() => copyToClipboard(data.target)}
            className="shrink-0 text-xs font-medium text-accent hover:underline"
          >
            {copied ? 'Tersalin!' : 'Salin URL'}
          </button>
        </div>
      </header>

      {/* Info Cards */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <InfoCard label="Resolusi" value={data.resolution || '—'} />
        <InfoCard label="FPS" value={String(data.fps || '—')} />
        <InfoCard label="Durasi" value={data.durationSec ? `${data.durationSec}s` : '—'} />
        <InfoCard label="Slots" value={String(data.imageSlots.length)} />
      </div>

      {/* Image Grid */}
      {data.imageSlots.length > 0 && (
        <section className="space-y-3">
          <h2 className="text-sm font-semibold text-primary">Slot Gambar</h2>
          <div className="grid grid-cols-3 gap-2 sm:grid-cols-4">
            {data.imageSlots.map((slot, i) => {
              const media = data.media.find(m => m.uri === slot || m.filename === slot)
              const src = media?.url ? `/api/media?url=${encodeURIComponent(media.url)}` : null
              return (
                <button
                  key={i}
                  onClick={() => src && setPreviewImg(src)}
                  className="group relative aspect-square overflow-hidden rounded-xl border border-border bg-surface"
                >
                  {src ? (
                    <img src={src} alt={`Slot ${i+1}`} className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-110" loading="lazy" />
                  ) : (
                    <div className="flex h-full items-center justify-center text-xs text-muted">Kosong</div>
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

      {/* Audio Section */}
      {data.audioList.length > 0 && (
        <section className="space-y-3">
          <h2 className="text-sm font-semibold text-primary">Audio</h2>
          <div className="space-y-2">
            {data.audioList.map((a, i) => (
              <div key={i} className="rounded-xl border border-border bg-surface p-3">
                <p className="mb-2 truncate text-xs text-muted">{a.src}</p>
                <audio controls src={a.url} className="w-full h-10" />
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Semua Media */}
      {data.media.length > 0 && (
        <section className="space-y-3">
          <h2 className="text-sm font-semibold text-primary">Semua Media ({data.media.length})</h2>
          <div className="overflow-hidden rounded-xl border border-border bg-surface divide-y divide-border/50">
            {data.media.map((m, i) => (
              <div key={i} className="flex items-center justify-between p-3 text-xs">
                <div className="flex items-center gap-2 min-w-0 pr-4">
                  <span className="shrink-0 rounded bg-border px-1.5 py-0.5 text-[10px] font-mono text-muted uppercase">
                    {m.type.split('/')[0]}
                  </span>
                  <span className="truncate text-primary" title={m.filename}>{m.filename}</span>
                </div>
                {m.url && (
                  <button onClick={() => copyToClipboard(m.url!)} className="shrink-0 text-accent hover:underline">
                    Copy
                  </button>
                )}
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Image Modal */}
      {previewImg && (
        <div 
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/90 p-4 backdrop-blur-sm"
          onClick={() => setPreviewImg(null)}
        >
          <div className="relative max-h-full max-w-3xl overflow-hidden rounded-xl">
            <img src={previewImg} alt="Preview" className="max-h-[85vh] w-auto object-contain" />
            <button 
              onClick={() => setPreviewImg(null)}
              className="absolute top-2 right-2 flex h-8 w-8 items-center justify-center rounded-full bg-black/50 text-white backdrop-blur hover:bg-black"
            >
              ✕
            </button>
          </div>
        </div>
      )}
    </div>
  )
}

function InfoCard({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl border border-border bg-surface p-3">
      <div className="text-[10px] uppercase tracking-wider text-muted">{label}</div>
      <div className="mt-1 truncate text-sm font-semibold text-primary">{value}</div>
    </div>
  )
}

export default function PresetPage() {
  return (
    <Suspense fallback={<div className="h-40 animate-pulse rounded-xl bg-surface" />}>
      <Content />
    </Suspense>
  )
}