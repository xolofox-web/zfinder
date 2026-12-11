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
      <div className="space-y-3">
        <div className="h-6 w-1/2 animate-pulse rounded bg-card" />
        <div className="h-40 animate-pulse rounded-lg bg-card" />
      </div>
    )
  }

  if (error) {
    return (
      <div className="space-y-3">
        <div className="rounded-lg border border-bad/40 bg-bad/10 p-4 text-sm text-bad">{error}</div>
        <a href="/" className="text-sm text-accent underline">
          ← Kembali ke pencarian
        </a>
      </div>
    )
  }

  if (!data) return null

  return (
    <div className="space-y-5">
      <header>
        <h1 className="text-lg font-semibold">{data.title || data.name}</h1>
        <p className="mt-1 break-all text-xs text-muted">{data.target}</p>
      </header>

      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <Stat label="Resolusi" value={data.resolution || '—'} />
        <Stat label="FPS" value={String(data.fps ?? '—')} />
        <Stat label="Durasi" value={data.durationSec ? `${data.durationSec}s` : '—'} />
        <Stat label="Slot" value={String(data.imageSlots.length)} />
      </div>

      {data.imageSlots.length > 0 && (
        <section className="space-y-2">
          <h2 className="text-sm font-medium">Slot Gambar ({data.imageSlots.length})</h2>
          <div className="grid grid-cols-3 gap-2">
            {data.imageSlots.slice(0, 12).map((slotUri, i) => {
              const media = data.media.find(m => m.uri === slotUri || m.filename === slotUri)
              const src = media?.url
                ? `/api/media?url=${encodeURIComponent(media.url)}`
                : null
              return (
                <div key={i} className="overflow-hidden rounded-lg border border-line bg-card">
                  {src ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={src}
                      alt=""
                      className="aspect-square w-full object-cover"
                      loading="lazy"
                      onError={e => {
                        const el = e.currentTarget as HTMLImageElement
                        el.style.display = 'none'
                      }}
                    />
                  ) : (
                    <div className="flex aspect-square items-center justify-center text-xs text-muted">
                      Slot {i + 1}
                    </div>
                  )}
                </div>
              )
            })}
          </div>
          {data.imageSlots.length > 12 && (
            <p className="text-xs text-muted">+{data.imageSlots.length - 12} slot lainnya</p>
          )}
        </section>
      )}

      {data.audioList.length > 0 && (
        <section className="space-y-2">
          <h2 className="text-sm font-medium">Audio ({data.audioList.length})</h2>
          {data.audioList.map((a, i) => (
            <div key={i} className="rounded-lg border border-line bg-card p-3 text-xs">
              <a
                href={a.url}
                target="_blank"
                rel="noreferrer"
                className="break-all text-accent underline"
              >
                {a.src}
              </a>
            </div>
          ))}
        </section>
      )}

      {data.media.length > 0 && (
        <section className="space-y-2">
          <h2 className="text-sm font-medium">Semua Media ({data.media.length})</h2>
          <div className="space-y-1">
            {data.media.slice(0, 30).map((m, i) => (
              <div
                key={i}
                className="truncate rounded border border-line bg-card p-2 text-xs"
                title={m.filename}
              >
                <span className="text-muted">{m.type}</span> · {m.filename}
              </div>
            ))}
            {data.media.length > 30 && (
              <p className="text-xs text-muted">+{data.media.length - 30} media lainnya</p>
            )}
          </div>
        </section>
      )}
    </div>
  )
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg border border-line bg-card p-3">
      <div className="text-[10px] uppercase tracking-wide text-muted">{label}</div>
      <div className="mt-1 truncate text-sm font-medium">{value}</div>
    </div>
  )
}

export default function PresetPage() {
  return (
    <Suspense
      fallback={
        <div className="space-y-3">
          <div className="h-6 w-1/2 animate-pulse rounded bg-card" />
          <div className="h-40 animate-pulse rounded-lg bg-card" />
        </div>
      }
    >
      <Content />
    </Suspense>
  )
}