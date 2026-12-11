'use client'

import { useState } from 'react'

type Endpoint = {
  method: 'GET' | 'POST'
  path: string
  title: string
  desc: string
  params: string
  curl: string
  response: object
}

const endpoints: Endpoint[] = [
  {
    method: 'GET',
    path: '/api/search',
    title: 'Cari Preset',
    desc: 'Cari preset berdasarkan kata kunci.',
    params: 'q (string, required) — kata kunci pencarian',
    curl: `curl -X GET "https://amfinder-anda.vercel.app/api/search?q=alight+motion"`,
    response: {
      ok: true,
      platform: 'tiktok',
      items: [
        {
          id: '7428…',
          url: 'https://www.tiktok.com/@user/video/7428…',
          title: 'Alight Motion Glow Preset',
          author: '@user',
          thumb: 'https://…',
        },
      ],
      total: 1,
      hasMore: false,
      cursor: null,
    },
  },
  {
    method: 'GET',
    path: '/api/find',
    title: 'Deteksi Preset dari Video',
    desc: 'Temukan preset dari link video TikTok/Instagram.',
    params: 'url (string, required) — URL video (http/https)',
    curl: `curl -X GET "https://amfinder-anda.vercel.app/api/find?url=https%3A%2F%2Fwww.tiktok.com%2F%40user%2Fvideo%2F7428..."`,
    response: {
      ok: true,
      author: '@user',
      presets: [{ url: 'https://alight.link/abc', title: 'Preset Title', type: 'alight' }],
      scanned: 4,
    },
  },
  {
    method: 'GET',
    path: '/api/preset',
    title: 'Detail Preset',
    desc: 'Ambil detail preset dari XML (Alight / Drive / URL / nama preset).',
    params: 'url (string, required) — preset URL atau nama preset',
    curl: `curl -X GET "https://amfinder-anda.vercel.app/api/preset?url=https%3A%2F%2Falight.link%2Fabc"`,
    response: {
      ok: true,
      title: 'My Preset',
      resolution: '1080x1920',
      fps: 60,
      durationSec: 15,
      imageSlots: ['slot1.png', 'slot2.png'],
      audioList: [{ src: 'music.mp3', url: 'https://…' }],
      media: [{ uri: 'slot1.png', filename: 'slot1.png', type: 'image/png', url: 'https://…' }],
    },
  },
  {
    method: 'GET',
    path: '/api/media',
    title: 'Media Proxy',
    desc: 'Proxy aset preset agar tidak kena hotlink protection. Hanya izinkan domain AM API.',
    params: 'url (string, required) — harus prefix domain AM_API_BASE_URL + /preset/',
    curl: `curl -X GET "https://amfinder-anda.vercel.app/api/media?url=https%3A%2F%2Fam.izzxd.my.id%2Fpreset%2Fslot1.png"`,
    response: { note: 'Mengembalikan binary image (bukan JSON)' },
  },
  {
    method: 'GET',
    path: '/api/health',
    title: 'Health Check',
    desc: 'Cek status upstream API dan konfigurasi Telegram.',
    params: '— (tidak ada)',
    curl: `curl -X GET "https://amfinder-anda.vercel.app/api/health"`,
    response: {
      amApi: { ok: true, base: 'https://am.izzxd.my.id', latencyMs: 340 },
      telegram: { configured: true, webhookSecretSet: true },
      time: '2025-01-01T00:00:00.000Z',
    },
  },
  {
    method: 'POST',
    path: '/api/telegram/setup',
    title: 'Register Telegram Webhook',
    desc: 'Daftarkan webhook bot ke Telegram. Butuh ADMIN_SECRET di query string.',
    params: 'query: key (string, required) — TELEGRAM_ADMIN_SECRET\nbody: { url?: string } — default ke NEXT_PUBLIC_APP_URL + /api/telegram/webhook',
    curl: `curl -X POST "https://amfinder-anda.vercel.app/api/telegram/setup?key=ADMIN_SECRET" \\
  -H "Content-Type: application/json" \\
  -d '{"url":"https://amfinder-anda.vercel.app/api/telegram/webhook"}'`,
    response: { ok: true, url: 'https://amfinder-anda.vercel.app/api/telegram/webhook', result: true },
  },
]

export default function DocsPage() {
  const [copied, setCopied] = useState<string | null>(null)

  async function copy(text: string, key: string) {
    try {
      await navigator.clipboard.writeText(text)
      setCopied(key)
      setTimeout(() => setCopied(null), 1500)
    } catch {
      setCopied(null)
    }
  }

  return (
    <div className="space-y-6">
      <header>
        <h1 className="text-xl font-semibold">API Documentation</h1>
        <p className="mt-1 text-sm text-muted">
          Endpoint publik AMFinder. Semua respons JSON kecuali <code>/api/media</code>.
        </p>
      </header>

      {endpoints.map((ep, i) => (
        <section key={i} className="space-y-2 rounded-xl border border-line bg-card p-4">
          <div className="flex flex-wrap items-center gap-2">
            <span
              className={`rounded px-2 py-0.5 text-[10px] font-bold ${
                ep.method === 'GET' ? 'bg-ok/20 text-ok' : 'bg-accent/20 text-accent'
              }`}
            >
              {ep.method}
            </span>
            <code className="font-mono text-xs text-white">{ep.path}</code>
          </div>
          <h2 className="text-sm font-semibold">{ep.title}</h2>
          <p className="text-xs text-muted">{ep.desc}</p>

          <div className="text-xs">
            <span className="text-muted">Params: </span>
            <span className="whitespace-pre-wrap break-words text-white">{ep.params}</span>
          </div>

          <div>
            <div className="mb-1 flex items-center justify-between">
              <span className="text-xs font-medium">cURL</span>
              <button
                type="button"
                onClick={() => copy(ep.curl, `curl-${i}`)}
                className="rounded border border-line px-2 py-0.5 text-[10px] text-muted transition hover:border-accent hover:text-white"
              >
                {copied === `curl-${i}` ? '✓ Tersalin' : 'Copy'}
              </button>
            </div>
            <pre className="overflow-x-auto rounded-lg bg-black p-2 text-[11px] text-zinc-300">
              {ep.curl}
            </pre>
          </div>

          <div>
            <span className="text-xs font-medium">Contoh Response</span>
            <pre className="mt-1 overflow-x-auto rounded-lg bg-black p-2 text-[11px] text-zinc-300">
              {JSON.stringify(ep.response, null, 2)}
            </pre>
          </div>
        </section>
      ))}
    </div>
  )
}