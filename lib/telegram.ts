const TG_BASE = 'https://api.telegram.org'

export type TgUpdate = {
  update_id: number
  message?: {
    message_id: number
    from?: { id: number; first_name?: string; username?: string }
    chat: { id: number; type: string }
    text?: string
    reply_to_message?: { text?: string }
  }
  callback_query?: {
    id: string
    data?: string
    message?: { message_id: number; chat: { id: number; type: string } }
  }
}

async function tgCall<T = unknown>(method: string, payload: Record<string, unknown>): Promise<T> {
  const token = process.env.TELEGRAM_BOT_TOKEN
  if (!token) throw new Error('TELEGRAM_BOT_TOKEN belum diset')

  const res = await fetch(`${TG_BASE}/bot${token}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(15000),
  })

  const data = (await res.json().catch(() => ({}))) as { ok?: boolean; description?: string; result?: T }
  if (!res.ok || data.ok === false) {
    throw new Error(`Telegram ${method} gagal: ${data.description || res.status}`)
  }
  return data.result as T
}

export async function sendMessage(
  chatId: number | string,
  text: string,
  extra: Record<string, unknown> = {}
) {
  const safe = text.length > 4000 ? text.slice(0, 3990) + '\n\n…' : text
  return tgCall('sendMessage', {
    chat_id: chatId,
    text: safe,
    parse_mode: 'HTML',
    disable_web_page_preview: true,
    ...extra,
  })
}

export async function sendChatAction(chatId: number | string, action = 'typing') {
  return tgCall('sendChatAction', { chat_id: chatId, action }).catch(() => undefined)
}

// Wajib dipanggil setelah tombol inline ditekan, supaya ikon loading di tombol berhenti.
export async function answerCallbackQuery(callbackQueryId: string, text?: string) {
  return tgCall('answerCallbackQuery', { callback_query_id: callbackQueryId, text }).catch(
    () => undefined
  )
}

export async function setWebhook(url: string, secretToken: string) {
  return tgCall('setWebhook', {
    url,
    secret_token: secretToken,
    allowed_updates: ['message', 'callback_query'],
    drop_pending_updates: true,
  })
}

export async function getWebhookInfo() {
  return tgCall<{
    url: string
    pending_update_count: number
    last_error_message?: string
    last_error_date?: number
  }>('getWebhookInfo', {})
}

export function escapeHtml(s: string) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}
