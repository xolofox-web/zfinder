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
    <div className="mx-auto max-w-2xl space-y-8 pt-4">
      <header className="space-y-2">
        <h1 className="text-2xl font-semibold tracking-tight text-white">Cari Preset</h1>
        <p className="text-sm text-zinc-400">
          Temukan preset Alight Motion atau ekstrak dari link video TikTok/IG.
        </p>
      </header>

      {/* Segmented Control Modern */}
      <div className="flex rounded-lg bg-zinc-900 p-1 border border-zinc-800">
        <button
          type="button"
          onClick={() => setTab('search')}
          className={`flex-1 rounded-md py-1.5 text-sm font-medium transition-all ${
            tab === 'search'
              ? 'bg-zinc-800 text-white shadow-sm'
              : 'text-zinc-400 hover:text-zinc-200'
          }`}
        >
          Pencarian
        </button>
        <button
          type="button"
          onClick={() => setTab('find')}
          className={`flex-1 rounded-md py-1.5 text-sm font-medium transition-all ${
            tab === 'find'
              ? 'bg-zinc-800 text-white shadow-sm'
              : 'text-zinc-400 hover:text-zinc-200'
          }`}
        >
          Dari Video
        </button>
      </div>

      <form onSubmit={run} className="space-y-3">
        <div className="relative">
          <input
            value={q}
            onChange={e => setQ(e.target.value)}
            placeholder={
              tab === 'search'
                ? 'Ketik nama preset...'
                : 'Tempel link TikTok/IG...'
            }
            className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-4 py-2.5 text-sm text-white placeholder-zinc-500 outline-none transition-colors focus:border-zinc-500 focus:ring-1 focus:ring-zinc-500"
            autoComplete="off"
          />
        </div>
        <button
          type="submit"
          disabled={loading}
          className="w-full rounded-lg bg-white py-2.5 text-sm font-semibold text-black transition-colors hover:bg-zinc-200 disabled:opacity-50"
        >
          {loading ? 'Memproses...' : tab === 'search' ? 'Cari Preset' : 'Deteksi Preset'}
        </button>
      </form>

      {error && (
        <div className="rounded-lg border border-red-900/50 bg-red-950/20 p-3 text-sm text-red-400">
          {error}
        </div>
      )}

      {items && (
        <section className="space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-medium text-zinc-300">Hasil Pencarian</h2>
            <span className="text-xs text-zinc-500">{items.length} ditemukan</span>
          </div>
          {items.length === 0 && (
            <div className="rounded-lg border border-zinc-800 bg-zinc-900/50 p-8 text-center text-sm text-zinc-500">
              Tidak ada hasil. Coba kata kunci lain.
            </div>
          )}
          <div className="grid gap-2">
            {items.map(it => (
              <PresetRow key={it.id} item={it} />
            ))}
          </div>
        </section>
      )}

      {found && (
        <section className="space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-medium text-zinc-300">Preset Terdeteksi</h2>
            <span className="text-xs text-zinc-500">{found.length} ditemukan</span>
          </div>
          {found.length === 0 && (
            <div className="rounded-lg border border-zinc-800 bg-zinc-900/50 p-8 text-center text-sm text-zinc-500">
              Tidak ada preset terdeteksi dari video ini.
            </div>
          )}
          <div className="grid gap-2">
            {found.map((p, i) => (
              <Link
                key={i}
                href={`/preset?url=${encodeURIComponent(p.url)}`}
                className="group flex flex-col gap-1 rounded-lg border border-zinc-800 bg-zinc-900/40 p-3 transition-all hover:bg-zinc-900 hover:border-zinc-700"
              >
                <div className="truncate text-sm font-medium text-zinc-200 group-hover:text-white">
                  {p.title || 'Preset Tanpa Judul'}
                </div>
                <div className="truncate text-xs text-zinc-500">{p.url}</div>
              </Link>
            ))}
          </div>
        </section>
      )}
    </div>
  )
}

function PresetRow({ item }: { item: Item }) {
  return (
    <div className="group flex items-center gap-3 rounded-lg border border-zinc-800 bg-zinc-900/40 p-3 transition-all hover:bg-zinc-900 hover:border-zinc-700">
      {item.thumb ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={item.thumb}
          alt=""
          loading="lazy"
          className="h-14 w-14 flex-shrink-0 rounded-md border border-zinc-800 object-cover"
          onError={e => {
            ;(e.currentTarget as HTMLImageElement).style.display = 'none'
          }}
        />
      ) : (
        <div className="flex h-14 w-14 flex-shrink-0 items-center justify-center rounded-md border border-zinc-800 bg-zinc-950 text-xs text-zinc-600">
          No Img
        </div>
      )}
      
      <div className="min-w-0 flex-1">
        <div className="truncate text-sm font-medium text-zinc-200 group-hover:text-white">
          {item.title || '(tanpa judul)'}
        </div>
        <div className="mt-0.5 truncate text-xs text-zinc-500">
          {item.author || 'Anonim'} · <span className="capitalize">{item.platform || 'web'}</span>
        </div>
        <div className="mt-2 flex items-center gap-2">
          <Link
            href={`/preset?url=${encodeURIComponent(item.url)}`}
            className="rounded bg-zinc-800 px-2.5 py-1 text-[11px] font-medium text-white transition-colors hover:bg-zinc-700"
          >
            Buka Detail
          </Link>
          <a
            href={item.url}
            target="_blank"
            rel="noreferrer"
            className="rounded px-2.5 py-1 text-[11px] font-medium text-zinc-400 transition-colors hover:text-white"
          >
            Sumber ↗
          </a>
        </div>
      </div>
    </div>
  )
}