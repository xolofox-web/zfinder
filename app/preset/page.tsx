'use client'

import { Suspense, useEffect, useState } from 'react'
import { useSearchParams } from 'next/navigation'

type Media = {
  uri: string
  filename: string
  title: string
  type: string
  url?: string
}

type Preset = {
  ok: boolean
  target: string
  name: string
  title: string
  resolution: string | null
  width: number | null
  height: number | null
  fps: number | null
  durationMs: number | null
  durationSec: number | null
  imageSlots: string[]
  audioList: { src: string; url: string }[]
  media: Media[]
  xmlLength: number
  xmlPreview?: string
}

// Helper untuk memperbaiki bug HTML entity (seperti &#129418;)
function decodeHTML(str: string) {
  return str.replace(/&#(\d+);/g, (match, dec) => String.fromCharCode(dec))
}

function Content() {
  const params = useSearchParams()
  const target = params.get('url') || ''
  const [data, setData] = useState<Preset | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    if (!target) {
      setError('Parameter url tidak ada')
      setLoading(false)
      return
    }

    let alive = true
    ;(async () => {
      try {
        const r = await fetch(`/api/preset?url=${encodeURIComponent(target)}`)
        const j = await r.json()
        if (!r.ok || !j.ok) throw new Error(j.error || 'Gagal memuat preset')
        if (alive) setData(j)
      } catch (e) {
        if (alive) setError(e instanceof Error ? e.message : 'Error')
      } finally {
        if (alive) setLoading(false)
      }
    })()

    return () => {
      alive = false
    }
  }, [target])

  if (loading) {
    return (
      <div className="space-y-4">
        <div className="h-8 w-1/2 animate-pulse rounded bg-zinc-900" />
        <div className="h-24 animate-pulse rounded-lg bg-zinc-900" />
      </div>
    )
  }

  if (error) {
    return (
      <div className="space-y-4">
        <div className="rounded-lg border border-red-900/50 bg-red-950/20 p-4 text-sm text-red-400">{error}</div>
        <a href="/" className="inline-block text-sm text-zinc-400 hover:text-white">
          ← Kembali
        </a>
      </div>
    )
  }

  if (!data) return null

  return (
    <div className="mx-auto max-w-2xl space-y-8 pb-10">
      <header className="space-y-2">
        <h1 className="text-2xl font-semibold tracking-tight text-white break-words">
          {decodeHTML(data.title || data.name)}
        </h1>
        <p className="text-xs text-zinc-500 break-all">{data.target}</p>
      </header>

      {/* Grid Statistik (Bento Style) */}
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <Stat label="Resolusi" value={data.resolution || '—'} />
        <Stat label="FPS" value={String(data.fps ?? '—')} />
        <Stat label="Durasi" value={data.durationSec ? `${data.durationSec}s` : '—'} />
        <Stat label="Slot" value={String(data.imageSlots.length)} />
      </div>

      {data.imageSlots.length > 0 && (
        <section className="space-y-3">
          <h2 className="text-sm font-medium text-zinc-300">Slot Gambar</h2>
          <div className="grid grid-cols-3 gap-2">
            {data.imageSlots.slice(0, 12).map((slotUri, i) => {
              const media = data.media.find(m => m.uri === slotUri || m.filename === slotUri)
              const src = media?.url
                ? `/api/media?url=${encodeURIComponent(media.url)}`
                : null
              return (
                <div key={i} className="group relative aspect-square overflow-hidden rounded-lg border border-zinc-800 bg-zinc-900">
                  {src ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={src}
                      alt=""
                      className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-105"
                      loading="lazy"
                    />
                  ) : (
                    <div className="flex h-full items-center justify-center text-xs text-zinc-600">
                      Slot {i + 1}
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        </section>
      )}

      {data.audioList.length > 0 && (
        <section className="space-y-3">
          <h2 className="text-sm font-medium text-zinc-300">Audio</h2>
          <div className="space-y-2">
            {data.audioList.map((a, i) => (
              <div key={i} className="rounded-lg border border-zinc-800 bg-zinc-900/50 p-3">
                <a
                  href={a.url}
                  target="_blank"
                  rel="noreferrer"
                  className="text-xs text-blue-400 hover:underline break-all"
                >
                  {a.src}
                </a>
              </div>
            ))}
          </div>
        </section>
      )}

      {data.media.length > 0 && (
        <section className="space-y-3">
          <h2 className="text-sm font-medium text-zinc-300">Semua Media ({data.media.length})</h2>
          <div className="rounded-lg border border-zinc-800 bg-zinc-900/50 divide-y divide-zinc-800/50">
            {data.media.slice(0, 15).map((m, i) => (
              <div key={i} className="flex items-center justify-between p-3 text-xs">
                <div className="truncate text-zinc-300 font-mono">{m.filename}</div>
                <div className="ml-4 shrink-0 text-zinc-500">{m.type.split('/')[1] || m.type}</div>
              </div>
            ))}
          </div>
          {data.media.length > 15 && (
            <p className="text-center text-xs text-zinc-500">+{data.media.length - 15} media lainnya</p>
          )}
        </section>
      )}
    </div>
  )
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg border border-zinc-800 bg-zinc-900/50 p-3">
      <div className="text-[10px] uppercase tracking-wider text-zinc-500">{label}</div>
      <div className="mt-1 truncate text-sm font-semibold text-zinc-200">{value}</div>
    </div>
  )
}

export default function PresetPage() {
  return (
    <Suspense fallback={<div className="h-40 animate-pulse rounded-lg bg-zinc-900" />}>
      <Content />
    </Suspense>
  )
}