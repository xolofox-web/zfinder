// app/api/cron/sessions/route.ts
// Dipanggil berkala (cron) untuk mengirim pesan "Sesi berakhir" ke pengguna yang
// sudah 30 menit tidak aktif, menjalankan broadcast terjadwal (atau melanjutkan yang
// belum selesai), dan membersihkan data kedaluwarsa. Membutuhkan Supabase (PERSISTENT)
// agar data terbaca lintas instance. Panggil tiap 5 menit (mis. lewat cron-job.org).
import { NextResponse } from 'next/server'
import { errorMessage, redactText } from '@/lib/error-redact'
import { sendMessage } from '@/lib/telegram'
import * as store from '@/lib/bot-store'
import { notifyAdmin, runBroadcast, summaryText } from '@/lib/broadcast'

export const runtime = 'nodejs'
export const maxDuration = 60

const EXPIRED_TEXT =
  '⏸ <b>Sesi berakhir.</b>\nBot berhenti karena tidak dipakai selama 30 menit.\n\nTekan <b>Start</b> untuk memulai lagi.'

const START_INLINE = {
  inline_keyboard: [[{ text: '▶️ Start', callback_data: 'session:start' }]],
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

export async function GET(req: Request) {
  try {
    return await handleSessions(req)
  } catch (e) {
    await store.logBotError({
      source: 'cron_sessions',
      functionName: 'GET /api/cron/sessions',
      error: e,
      route: '/api/cron/sessions',
      httpStatus: 500,
      requestId: req.headers.get('x-vercel-id'),
    })
    return NextResponse.json({ ok: false, error: 'Cron gagal. Coba lagi.' }, { status: 500 })
  }
}

async function handleSessions(req: Request) {
  // Vercel Cron mengirim "Authorization: Bearer <CRON_SECRET>". Untuk cron eksternal
  // (mis. cron-job.org) bisa juga lewat ?secret=<CRON_SECRET>.
  const secret = process.env.CRON_SECRET
  const auth = req.headers.get('authorization') || ''
  const key = new URL(req.url).searchParams.get('secret') || ''
  if (!secret || (auth !== `Bearer ${secret}` && key !== secret)) {
    return new NextResponse('Unauthorized', { status: 401 })
  }

  if (!store.PERSISTENT) {
    return NextResponse.json({ ok: true, skipped: 'Supabase belum dikonfigurasi' })
  }
  // Saat mode perawatan, jangan kirim pesan apa pun ke pengguna.
  if (await store.isMaintenance()) {
    return NextResponse.json({ ok: true, skipped: 'mode perawatan aktif' })
  }

  const t0 = Date.now()
  const ids = await store.expiredSessions(200)
  const blocked = new Set(await store.listBlocked())
  let sent = 0
  let failed = 0

  for (const id of ids) {
    if (Date.now() - t0 > 25_000) break // sisakan waktu untuk broadcast terjadwal

    // Hapus dari daftar sesi dulu (sekaligus tandai sudah diberi tahu), supaya
    // eksekusi cron yang tumpang tindih tidak mengirim pesan dobel.
    const already = await store.wasNotified(id)
    await store.sessionStop(id)
    if (already || blocked.has(id)) continue

    try {
      await sendMessage(id, EXPIRED_TEXT, { reply_markup: START_INLINE })
      sent++
    } catch (e) {
      failed++
      if (/403|blocked|deactivated|chat not found/i.test(e instanceof Error ? e.message : '')) {
        await store.removeUser(id)
      }
    }
    await sleep(40)
  }

  // Broadcast terjadwal yang sudah waktunya (atau yang terputus di tengah jalan).
  let broadcasts = 0
  try {
    for (const b of await store.dueBroadcasts()) {
      const left = 52_000 - (Date.now() - t0)
      if (left < 8_000) break // tidak cukup waktu; dilanjutkan di panggilan cron berikutnya
      if (!(await store.claimBroadcast(b.id))) continue // sudah diambil proses lain
      const r = await runBroadcast(b.id, left - 4_000)
      broadcasts++
      if (r) await notifyAdmin(b.createdBy, summaryText(r, true))
    }
  } catch (e) {
    await store.logBotError({
      source: 'cron_sessions',
      functionName: 'runBroadcast',
      error: e,
      route: '/api/cron/sessions',
      httpStatus: 500,
      requestId: req.headers.get('x-vercel-id'),
    })
    console.error('[cron] broadcast gagal:', redactText(errorMessage(e), 1000))
  }

  // Bersihkan cache kedaluwarsa, counter lama, dan catatan broadcast lama (tidak fatal kalau gagal).
  await store.cleanup().catch((e) => {
    console.error('[cron] cleanup gagal:', redactText(errorMessage(e), 1000))
    void store.logBotError({
      source: 'cron_sessions',
      functionName: 'cleanup',
      error: e,
      route: '/api/cron/sessions',
      httpStatus: 500,
      requestId: req.headers.get('x-vercel-id'),
    })
  })

  return NextResponse.json({ ok: true, expired: ids.length, sent, failed, broadcasts })
}
