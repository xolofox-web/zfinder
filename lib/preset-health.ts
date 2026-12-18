// lib/preset-health.ts
// Cek apakah link preset Alight Motion masih hidup: otomatis sebelum preset dikirim,
// dan manual lewat fitur "Cek Preset". Hanya HTTP 404 / 410 yang dianggap mati; kalau
// tidak bisa dipastikan (timeout, diblokir, dll) hasilnya "unknown", dan preset tetap
// ditampilkan supaya tidak ada preset bagus yang salah disembunyikan.
import * as store from '@/lib/bot-store'

const ALIGHT_HOST = /(^|\.)alightcreative\.com$|(^|\.)alightmotion\.com$|(^|\.)alight\.link$/i

export type LinkCheck = {
  url: string
  state: 'alive' | 'dead' | 'unknown'
  status?: number // kode HTTP dari server (kalau ada)
  reason?: string // alasan kalau "unknown"
}

async function probeDetail(url: string, timeoutMs: number): Promise<LinkCheck> {
  try {
    if (!ALIGHT_HOST.test(new URL(url).hostname)) {
      return { url, state: 'unknown', reason: 'bukan link Alight Motion' }
    }
    const res = await fetch(url, {
      method: 'GET',
      redirect: 'follow',
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; ZFinderBot/1.0)', Accept: 'text/html' },
      signal: AbortSignal.timeout(timeoutMs),
    })
    res.body?.cancel().catch(() => undefined) // tidak perlu isi halamannya
    if (res.status === 404 || res.status === 410) return { url, state: 'dead', status: res.status }
    if (res.ok) return { url, state: 'alive', status: res.status }
    return { url, state: 'unknown', status: res.status, reason: `server membalas HTTP ${res.status}` }
  } catch (e) {
    const timeout = e instanceof Error && /timeout|abort/i.test(`${e.name} ${e.message}`)
    return { url, state: 'unknown', reason: timeout ? 'server tidak merespons tepat waktu' : 'server tidak bisa dihubungi' }
  }
}

// ---------- cek otomatis (sebelum preset dikirim) ----------

export async function filterAlive<T extends { url: string }>(
  items: T[],
  maxCheck = 12
): Promise<{ alive: T[]; dead: T[]; newlyDead: number }> {
  const cands = items.slice(0, maxCheck)
  const known = await store.getLinkStatuses(cands.map((i) => i.url)).catch(() => ({}) as Record<string, boolean>)

  // Yang belum pernah dicek (atau catatannya sudah kedaluwarsa) dicek sekarang, bersamaan.
  const unknown = cands.filter((i) => !(i.url in known))
  const probed = await Promise.all(unknown.map((i) => probeDetail(i.url, 2500)))

  let newlyDead = 0
  const saves: Promise<unknown>[] = []
  for (const p of probed) {
    if (p.state === 'unknown') continue // tidak bisa dipastikan: jangan dicatat
    const alive = p.state === 'alive'
    known[p.url] = alive
    if (!alive) newlyDead++
    saves.push(store.setLinkStatus(p.url, alive).catch(() => undefined))
  }
  await Promise.all(saves)

  return {
    alive: items.filter((i) => known[i.url] !== false),
    dead: items.filter((i) => known[i.url] === false),
    newlyDead,
  }
}

// ---------- cek manual ----------

// Ambil link dari teks. "preset" = link Alight Motion, "other" = link lain (mis. TikTok).
export function splitLinks(text: string): { preset: string[]; other: string[] } {
  const found = text.match(/https?:\/\/[^\s<>"']+/gi) ?? []
  const preset: string[] = []
  const other: string[] = []
  for (const raw of found) {
    const url = raw.replace(/[.,;:!?)\]]+$/, '') // buang tanda baca di ujung
    let host = ''
    try {
      host = new URL(url).hostname
    } catch {
      continue
    }
    const list = ALIGHT_HOST.test(host) ? preset : other
    if (!list.includes(url)) list.push(url)
  }
  return { preset: preset.slice(0, 5), other }
}

// Cek langsung ke server (tidak memakai catatan lama) dan perbarui catatannya.
export async function checkLink(url: string): Promise<LinkCheck> {
  const r = await probeDetail(url, 6000)
  if (r.state !== 'unknown') await store.setLinkStatus(url, r.state === 'alive').catch(() => undefined)
  return r
}
