// lib/preset-health.ts
// Cek otomatis apakah link preset masih hidup, sebelum dikirim ke pengguna.
// Hanya HTTP 404 / 410 yang dianggap mati; kalau gagal dicek (timeout, diblokir, dll)
// preset dianggap masih hidup, supaya tidak ada preset bagus yang salah disembunyikan.
import * as store from '@/lib/bot-store'

const ALIGHT_HOST = /(^|\.)alightcreative\.com$|(^|\.)alightmotion\.com$/i

async function probe(url: string): Promise<boolean | null> {
  try {
    if (!ALIGHT_HOST.test(new URL(url).hostname)) return null
    const res = await fetch(url, {
      method: 'GET',
      redirect: 'follow',
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; ZFinderBot/1.0)', Accept: 'text/html' },
      signal: AbortSignal.timeout(2500),
    })
    res.body?.cancel().catch(() => undefined) // tidak perlu isi halamannya
    return res.status === 404 || res.status === 410 ? false : true
  } catch {
    return null // tidak bisa dipastikan
  }
}

export async function filterAlive<T extends { url: string }>(
  items: T[],
  maxCheck = 12
): Promise<{ alive: T[]; dead: T[]; newlyDead: number }> {
  const cands = items.slice(0, maxCheck)
  const known = await store.getLinkStatuses(cands.map((i) => i.url)).catch(() => ({}) as Record<string, boolean>)

  // Yang belum pernah dicek (atau catatannya sudah kedaluwarsa) dicek sekarang, bersamaan.
  const unknown = cands.filter((i) => !(i.url in known))
  const probed = await Promise.all(unknown.map(async (i) => ({ url: i.url, alive: await probe(i.url) })))

  let newlyDead = 0
  const saves: Promise<unknown>[] = []
  for (const p of probed) {
    if (p.alive === null) continue
    known[p.url] = p.alive
    if (!p.alive) newlyDead++
    saves.push(store.setLinkStatus(p.url, p.alive).catch(() => undefined))
  }
  await Promise.all(saves)

  return {
    alive: items.filter((i) => known[i.url] !== false),
    dead: items.filter((i) => known[i.url] === false),
    newlyDead,
  }
}
