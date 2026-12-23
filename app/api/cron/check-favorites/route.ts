// app/api/cron/check-favorites/route.ts
// Dipanggil otomatis oleh Vercel Cron (lihat vercel.json), 1x sehari.
//
// Mengecek ulang semua link preset yang ada di ⭐ Favorit siapa pun. Kalau status
// sebuah link BERUBAH dari yang terakhir diketahui (aktif -> mati, atau mati -> aktif
// lagi), semua pengguna yang memfavoritkannya dikirimi pesan pemberitahuan otomatis.
//
// Catatan skala: tiap link dicek lewat permintaan HTTP sungguhan (maks ~6 detik/link),
// dijalankan 10 sekaligus. Dalam batas waktu function (60 detik) itu cukup untuk
// beberapa ratus link unik per hari; kalau Favorit sudah menampung ribuan link unik,
// sebagian akan lanjut dicek di jadwal berikutnya (tidak hilang, cuma tertunda).

import { NextResponse } from 'next/server'
import * as store from '@/lib/bot-store'
import { checkLink } from '@/lib/preset-health'
import { sendMessage, escapeHtml } from '@/lib/telegram'

export const runtime = 'nodejs'
export const maxDuration = 60

const CONCURRENCY = 10

async function mapLimit<T>(items: T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
  let i = 0
  async function worker() {
    while (i < items.length) {
      const idx = i++
      await fn(items[idx])
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
}

export async function GET(req: Request) {
  const auth = req.headers.get('authorization')
  if (!process.env.CRON_SECRET || auth !== `Bearer ${process.env.CRON_SECRET}`) {
    return new NextResponse('Unauthorized', { status: 401 })
  }

  let byUrl: Map<string, number[]>
  try {
    byUrl = await store.allFavoriteUrls()
  } catch (e) {
    await store.logBotError({
      source: 'cron_check_favorites',
      functionName: 'GET /api/cron/check-favorites',
      error: e,
      route: '/api/cron/check-favorites',
      httpStatus: 500,
      requestId: req.headers.get('x-vercel-id'),
    })
    return NextResponse.json({ ok: false, error: 'Gagal memeriksa favorit. Coba lagi.' }, { status: 500 })
  }
  const urls = [...byUrl.keys()]

  let checked = 0
  let changed = 0
  let notified = 0

  await mapLimit(urls, CONCURRENCY, async (url) => {
    checked++
    const prev = await store.getFavoriteStatus(url).catch(() => null)
    const r = await checkLink(url).catch(() => null)
    if (!r || r.state === 'unknown') return // tidak bisa dipastikan: jangan simpulkan / catat apa-apa

    await store.setFavoriteStatus(url, r.state).catch(() => undefined)
    if (!prev || prev === r.state) return // belum pernah dicatat sebelumnya, atau memang tidak berubah

    changed++
    const text =
      r.state === 'dead'
        ? `🔴 <b>Preset di Favoritmu baru saja mati</b>\nLink berikut sekarang tidak bisa diakses lagi:\n<code>${escapeHtml(url)}</code>\n\n<i>Kamu masih bisa hapus dari Favorit lewat menu ⭐ Favorit.</i>`
        : `🟢 <b>Kabar baik!</b> Preset di Favoritmu yang sebelumnya mati, sekarang aktif lagi:\n<code>${escapeHtml(url)}</code>`

    for (const chatId of byUrl.get(url) ?? []) {
      try {
        await sendMessage(chatId, text)
        notified++
      } catch {
        // Lanjut ke pengguna berikutnya; satu gagal kirim tidak boleh menghentikan yang lain.
      }
    }
  })

  return NextResponse.json({ ok: true, urls: urls.length, checked, changed, notified })
}
