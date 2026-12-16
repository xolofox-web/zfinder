// lib/broadcast.ts
// Pengiriman broadcast (teks / foto, tombol link opsional). Dipakai oleh webhook
// (kirim sekarang) dan cron (broadcast terjadwal + melanjutkan yang belum selesai).
import * as store from '@/lib/bot-store'
import { escapeHtml, sendMessage } from '@/lib/telegram'

export type Draft = store.BroadcastPayload

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

// Panggil Telegram Bot API; melempar error (berisi kode + deskripsi) kalau gagal.
async function tg(method: string, payload: Record<string, unknown>): Promise<void> {
  const token = process.env.TELEGRAM_BOT_TOKEN
  if (!token) throw new Error('TELEGRAM_BOT_TOKEN belum diisi')
  const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(15_000),
  })
  const json = (await res.json().catch(() => null)) as { ok?: boolean; error_code?: number; description?: string } | null
  if (!json?.ok) {
    throw new Error(`Telegram ${method} ${json?.error_code ?? res.status}: ${json?.description ?? 'gagal'}`)
  }
}

export const broadcastText = (d: Draft) => `📢 <b>Pengumuman</b>\n\n${escapeHtml(d.text)}`

function broadcastMarkup(d: Draft) {
  return d.btnText && d.btnUrl ? { inline_keyboard: [[{ text: d.btnText, url: d.btnUrl }]] } : undefined
}

// Kirim satu pengumuman ke satu chat (dipakai juga untuk preview admin).
export async function sendDraft(chatId: number, d: Draft): Promise<void> {
  const reply_markup = broadcastMarkup(d)
  if (d.photo) {
    await tg('sendPhoto', {
      chat_id: chatId,
      photo: d.photo,
      caption: broadcastText(d),
      parse_mode: 'HTML',
      ...(reply_markup ? { reply_markup } : {}),
    })
  } else {
    await tg('sendMessage', {
      chat_id: chatId,
      text: broadcastText(d),
      parse_mode: 'HTML',
      ...(reply_markup ? { reply_markup } : {}),
    })
  }
}

// Penerima: semua pengguna kecuali yang diblokir.
export async function broadcastTargets(): Promise<number[]> {
  const [users, blocked] = await Promise.all([store.listUsers(), store.listBlocked().catch(() => [] as number[])])
  const skip = new Set(blocked)
  return users.filter((u) => !skip.has(u))
}

export type RunResult = { ok: number; fail: number; left: number; total: number; done: boolean }

// Kirim broadcast `id` sampai selesai atau waktu (maxMs) habis. Yang sudah menerima
// dilewati, jadi aman dijalankan ulang: sisanya akan dilanjutkan.
export async function runBroadcast(id: string, maxMs: number): Promise<RunResult | null> {
  const row = await store.getBroadcast(id)
  if (!row) return null

  const [targets, already] = await Promise.all([broadcastTargets(), store.sentSet(row.key)])
  const t0 = Date.now()
  let ok = 0
  let fail = 0
  let left = 0

  for (let i = 0; i < targets.length; i++) {
    const uid = targets[i]
    if (already.has(uid)) continue
    if (Date.now() - t0 > maxMs) {
      left = targets.slice(i).filter((u) => !already.has(u)).length
      break
    }
    try {
      await sendDraft(uid, row.payload)
      await store.markSent(row.key, uid)
      ok++
    } catch (e) {
      fail++
      // Pengguna yang memblokir bot / akun nonaktif dibuang dari daftar
      if (/403|blocked|deactivated|chat not found/i.test(e instanceof Error ? e.message : '')) {
        await store.removeUser(uid).catch(() => undefined)
      }
    }
    await sleep(40) // jaga di bawah batas kecepatan Telegram
  }

  const done = left === 0
  await store.updateBroadcast(id, { status: done ? 'done' : 'pending', sent: row.sent + ok, failed: row.failed + fail })
  return { ok, fail, left, total: targets.length, done }
}

export function summaryText(r: RunResult, scheduled = false): string {
  return (
    `✅ <b>Broadcast${scheduled ? ' terjadwal' : ''} ${r.done ? 'selesai' : 'berjalan'}</b>\n` +
    `Terkirim: <b>${r.ok}</b> · Gagal: <b>${r.fail}</b>` +
    (r.left > 0 ? `\n⏳ Sisa <b>${r.left}</b> pengguna akan dilanjutkan otomatis oleh cron.` : '')
  )
}

// Kabari admin yang membuat broadcast (dipakai cron).
export async function notifyAdmin(adminId: number, text: string) {
  if (adminId > 0) await sendMessage(adminId, text).catch(() => undefined)
}
