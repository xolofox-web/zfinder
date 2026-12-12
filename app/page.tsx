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
        if (!/^https?:\/\//i.test(query)) throw new Error('Masukkan URL video yang valid (http/https)')
        const r = await fetch(`/api/find?url=${encodeURIComponent(query)}`)
        const j = await r.json()
        if (!r.ok || !j.ok) throw new Error(j.error || 'Gagal menemukan preset')
        setFound(j.presets || [])
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Terjadi kesalahan sistem')
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className="mx-auto max-w-2xl space-y-8 pt-4">
      <header className="space-y-3 text-center">
        <h1 className="text-2xl font-semibold tracking-tight text-primary md:text-3xl">
          Temukan Preset Alight Motion
        </h1>
        <p className="text-sm text-muted">
          Cari berdasarkan nama atau ekstrak langsung dari tautan video TikTok & Instagram.
        </p>
      </header>

      {/* Modern Tabs */}
      <div className="mx-auto flex w-full max-w-sm rounded-lg border border-border bg-surface p-1">
        <button
          type="button"
          onClick={() => setTab('search')}
          className={`flex-1 rounded-md py-2 text-sm font-medium transition-all ${
            tab === 'search' ? 'bg-border text-primary shadow-sm' : 'text-muted hover:text-primary'
          }`}
        >
          Kata Kunci
        </button>
        <button
          type="button"
          onClick={() => setTab('find')}
          className={`flex-1 rounded-md py-2 text-sm font-medium transition-all ${
            tab === 'find' ? 'bg-border text-primary shadow-sm' : 'text-muted hover:text-primary'
          }`}
        >
          Link Video
        </button>
      </div>

      <form onSubmit={run} className="mx-auto max-w-xl space-y-3">
        <div className="relative">
          <input
            value={q}
            onChange={e => setQ(e.target.value)}
            placeholder={tab === 'search' ? 'Ketik nama preset...' : 'Tempel link TikTok/IG...'}
            className="w-full rounded-xl border border-border bg-surface px-4 py-3.5 text-sm text-primary placeholder-muted outline-none transition-colors focus:border-accent/50 focus:ring-1 focus:ring-accent/50"
            autoComplete="off"
          />
        </div>
        <button
          type="submit"
          disabled={loading}
          className="flex w-full items-center justify-center gap-2 rounded-xl bg-accent py-3.5 text-sm font-semibold text-black transition-transform hover:scale-[1.01] active:scale-[0.99] disabled:opacity-50 disabled:hover:scale-100"
        >
          {loading ? (
            <>
              <span className="h-4 w-4 animate-spin rounded-full border-2 border-black border-t-transparent" />
              Mencari...
            </>
          ) : (
            'Cari Preset'
          )}
        </button>
      </form>

      {/* Error State */}
      {error && (
        <div className="animate-fade-up rounded-xl border border-red-900/50 bg-red-950/20 p-4 text-center text-sm text-red-400">
          {error}
        </div>
      )}

      {/* Loading State (Skeleton) */}
      {loading && (
        <div className="space-y-3">
          {[1, 2, 3].map(i => (
            <div key={i} className="flex animate-pulse gap-4 rounded-xl border border-border bg-surface p-3">
              <div className="h-16 w-16 rounded-lg bg-border" />
              <div className="flex-1 space-y-2 py-1">
                <div className="h-4 w-3/4 rounded bg-border" />
                <div className="h-3 w-1/2 rounded bg-border" />
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Search Results */}
      {items && !loading && (
        <div className="animate-fade-up space-y-3">
          <div className="flex items-center justify-between text-xs text-muted">
            <span>Hasil Pencarian</span>
            <span>{items.length} ditemukan</span>
          </div>
          {items.length === 0 ? (
            <EmptyState text="Tidak ada preset ditemukan. Coba kata kunci lain." />
          ) : (
            items.map(it => <PresetRow key={it.id} item={it} />)
          )}
        </div>
      )}

      {/* Video Found Results */}
      {found && !loading && (
        <div className="animate-fade-up space-y-3">
          <div className="flex items-center justify-between text-xs text-muted">
            <span>Preset Terdeteksi</span>
            <span>{found.length} ditemukan</span>
          </div>
          {found.length === 0 ? (
            <EmptyState text="Tidak ada preset yang terdeteksi dari video ini." />
          ) : (
            found.map((p, i) => (
              <Link
                key={i}
                href={`/preset?url=${encodeURIComponent(p.url)}`}
                className="group flex flex-col gap-1 rounded-xl border border-border bg-surface p-4 transition-colors hover:bg-border/30"
              >
                <div className="truncate text-sm font-medium text-primary group-hover:text-accent">
                  {p.title || 'Preset Tanpa Judul'}
                </div>
                <div className="truncate text-xs text-muted">{p.url}</div>
              </Link>
            ))
          )}
        </div>
      )}
    </div>
  )
}

function PresetRow({ item }: { item: Item }) {
  return (
    <div className="group flex items-center gap-4 rounded-xl border border-border bg-surface p-3 transition-colors hover:bg-border/30">
      {item.thumb ? (
        <img
          src={item.thumb}
          alt=""
          loading="lazy"
          className="h-16 w-16 flex-shrink-0 rounded-lg border border-border object-cover"
          onError={e => { (e.currentTarget as HTMLImageElement).src = '' }}
        />
      ) : (
        <div className="flex h-16 w-16 flex-shrink-0 items-center justify-center rounded-lg border border-border bg-bg text-xs text-muted">
          No Img
        </div>
      )}
      <div className="min-w-0 flex-1">
        <div className="truncate text-sm font-medium text-primary group-hover:text-accent">
          {item.title || '(tanpa judul)'}
        </div>
        <div className="mt-1 truncate text-xs text-muted">
          @{item.author || 'anonim'} · {item.platform || 'web'}
        </div>
      </div>
      <Link
        href={`/preset?url=${encodeURIComponent(item.url)}`}
        className="shrink-0 rounded-lg bg-border px-3 py-2 text-xs font-medium text-primary transition-colors hover:bg-accent hover:text-black"
      >
        Buka
      </Link>
    </div>
  )
}

function EmptyState({ text }: { text: string }) {
  return (
    <div className="flex flex-col items-center justify-center rounded-xl border border-border border-dashed bg-surface py-12 text-center">
      <div className="mb-2 text-2xl">🔍</div>
      <p className="text-sm text-muted">{text}</p>
    </div>
  )
}