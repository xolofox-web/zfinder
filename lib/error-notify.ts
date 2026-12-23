// Kirim notifikasi error ke owner lewat Telegram.
// Pesan WAJIB sudah disensor (redactText) sebelum dikirim ke sini. Tidak pernah throw.
const COOLDOWN_MS = 10 * 60 * 1000
const lastSent = new Map<string, number>() // per instance serverless, bukan global

export async function notifyOwner(input: {
  source: string
  functionName: string
  message: string
}): Promise<void> {
  const token = process.env.TELEGRAM_BOT_TOKEN
  const chatId = process.env.OWNER_CHAT_ID // chat ID Telegram owner (bukan username)
  if (!token || !chatId || process.env.VERCEL_ENV !== 'production') return

  const key = `${input.source}:${input.functionName}`
  const now = Date.now()
  if (now - (lastSent.get(key) ?? 0) < COOLDOWN_MS) return
  lastSent.set(key, now)

  const waktu = new Date(now).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' })
  const text = [
    '⚠️ ZFinder error',
    `Waktu: ${waktu} WIB`,
    `Sumber: ${input.source}`,
    `Fungsi: ${input.functionName}`,
    `Pesan: ${input.message.slice(0, 500)}`,
  ].join('\n')

  try {
    const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId, text }),
      signal: AbortSignal.timeout(3000),
    })
    if (!res.ok) console.error('[notify-owner] gagal:', res.status)
  } catch {
    console.error('[notify-owner] gagal mengirim')
  }
}