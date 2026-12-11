'use client'

import { useState } from 'react'
import Link from 'next/link'

type Item = {
  id: string
  url: string
  title?: string
  author?: string
  thumb?: string
  platform?: string
}

type FoundPreset = { url: string; title?: string; type?: string }

export default function HomePage() {
  const [q, setQ] = useState('')
  const [tab, setTab] = useState<'search' | 'find'>('search')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [items, setItems] = useState<Item[] | null>(null)
  const [found, setFound] = useState<FoundPreset[] | null>(null)

  async function run(e: React.FormEvent) {
    e.preventDefault()
    const query = q.trim()
    if (!query) return

    setLoading(true)
    setError(null)
    setItems(null)
    setFound(null)

    try {
      if (tab === 'search') {
        const r = await fetch(`/api/search?q=${encodeURIComponent(query)}`)
        const j = await r.json()
        if (!r.ok || !j.ok) throw new Error(j.error || 'Gagal mencari')
        setItems(j.items || [])
      } else {
        if (!/^https?:\/\//i.test(query)) throw new Error('Masukkan URL video (http/https)')
        const r = await fetch(`/api/find?url=${encodeURIComponent(query)}`)
        const j = await r.json()
        if (!r.ok || !j.ok) throw new Error(j.error || 'Gagal menemukan preset')
        setFound(j.presets || [])
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Error')
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className="space-y-6">
      <header className="space-y-1">
        <h1 className="text-xl font-semibold">Cari Preset Alight Motion</h1>
        <p className="text-sm text-muted">
          Cari preset dari nama, atau tempel link video TikTok/IG untuk deteksi preset.
        </p>
      </header>

      <div className="grid grid-cols-2 gap-1 rounded-lg border border-line bg-card p-1">
        {(['search', 'find'] as const).map(t => (
          <button
            key={t}
            type="button"
            onClick={() => setTab(t)}
            className={`rounded-md py-2 text-sm font-medium transition ${
              tab === t ? 'bg-accent text-white' : 'text-muted'
            }`}
          >
            {t === 'search' ? '🔍 Cari' : '🎬 Find dari Video'}
          </button>
        ))}
      </div>

      <form onSubmit={run} className="space-y-3">
        <input
          value={q}
          onChange={e => setQ(e.target.value)}
          placeholder={
            tab === 'search'
              ? 'Contoh: alight motion glow, beat sync'
              : 'https://www.tiktok.com/@user/video/…'
          }
          className="w-full rounded-lg border border-line bg-card px-4 py-3 text-sm outline-none focus:border-accent"
          autoComplete="off"
        />
        <button
          type="submit"
          disabled={loading}
          className="w-full rounded-lg bg-accent py-3 text-sm font-semibold transition disabled:opacity-50"
        >
          {loading ? 'Mencari…' : tab === 'search' ? 'Cari Preset' : 'Deteksi Preset'}
        </button>
      </form>

      {error && (
        <div className="rounded-lg border border-bad/40 bg-bad/10 p-3 text-sm text-bad">{error}</div>
      )}

      {items && (
        <section className="space-y-2">
          <p className="text-xs text-muted">{items.length} hasil</p>
          {items.length === 0 && (
            <div className="rounded-lg border border-line bg-card p-4 text-sm text-muted">
              Tidak ada hasil. Coba kata kunci lain.
            </div>
          )}
          {items.map(it => (
            <PresetRow key={it.id} item={it} />
          ))}
        </section>
      )}

      {found && (
        <section className="space-y-2">
          <p className="text-xs text-muted">{found.length} preset terdeteksi</p>
          {found.length === 0 && (
            <div className="rounded-lg border border-line bg-card p-4 text-sm text-muted">
              Tidak ada preset terdeteksi dari video ini.
            </div>
          )}
          {found.map((p, i) => (
            <Link
              key={i}
              href={`/preset?url=${encodeURIComponent(p.url)}`}
              className="block rounded-lg border border-line bg-card p-3 text-sm transition hover:border-accent"
            >
              <div className="truncate font-medium">{p.title || p.url}</div>
              <div className="mt-1 truncate text-xs text-muted">{p.url}</div>
            </Link>
          ))}
        </section>
      )}
    </div>
  )
}

function PresetRow({ item }: { item: Item }) {
  return (
    <div className="flex items-center gap-3 rounded-lg border border-line bg-card p-3">
      {item.thumb && (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={item.thumb}
          alt=""
          loading="lazy"
          className="h-16 w-12 flex-shrink-0 rounded object-cover"
          onError={e => {
            ;(e.currentTarget as HTMLImageElement).style.display = 'none'
          }}
        />
      )}
      <div className="min-w-0 flex-1">
        <div className="truncate text-sm font-medium">{item.title || '(tanpa judul)'}</div>
        <div className="mt-0.5 truncate text-xs text-muted">
          {item.author || '—'} · {item.platform || 'unknown'}
        </div>
        <div className="mt-2 flex gap-2">
          <Link
            href={`/preset?url=${encodeURIComponent(item.url)}`}
            className="rounded border border-line px-2 py-1 text-xs transition hover:border-accent"
          >
            Detail
          </Link>
          <a
            href={item.url}
            target="_blank"
            rel="noreferrer"
            className="rounded border border-line px-2 py-1 text-xs text-muted transition hover:border-accent"
          >
            Sumber
          </a>
        </div>
      </div>
    </div>
  )
}