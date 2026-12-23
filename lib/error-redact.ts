// Redaksi pesan error. Tidak ada impor, aman dijalankan di edge/node.
// Target: tidak menyimpan token, key, kredensial, email, nomor/chat ID, atau URL query.

export const MAX_MESSAGE_LENGTH = 1000

const RULES: ReadonlyArray<readonly [RegExp, string]> = [
  // Blok private key.
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, '[private-key]'],
  // Token bot Telegram: <id>:<35+ karakter>.
  [/\b\d{6,}:[A-Za-z0-9_-]{30,}\b/g, '[telegram-token]'],
  // JWT.
  [/\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}/g, '[jwt]'],
  // Token provider umum.
  [/\bxox[abpsr]-[A-Za-z0-9-]{10,}/g, '[slack-token]'],
  [/\bgh[pousr]_[A-Za-z0-9]{20,}/g, '[github-token]'],
  [/\bAKIA[0-9A-Z]{16}\b/g, '[aws-key]'],
  [/\bAIza[0-9A-Za-z_-]{35}\b/g, '[google-api-key]'],
  [/\bsb_(?:secret|publishable)_[A-Za-z0-9_-]+/g, '[supabase-key]'],
  // Authorization header.
  [/\b(bearer|basic)\s+[A-Za-z0-9._~+/=-]+/gi, '$1 [redacted]'],
  // key=value / key: value.
  [/\b(api[_-]?key|apikey|token|secret|password|passwd|authorization)\b\s*[=:]\s*\S+/gi, '$1=[redacted]'],
  // URL: buang seluruh URL, termasuk path/webhook secret.
  [/https?:\/\/[^\s"'<>]+/gi, '[url]'],
  [/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, '[email]'],
  // LID WhatsApp.
  [/\b\d+@lid\b/g, '[lid]'],
  // Nomor telepon/chat ID ter-mask, mis. +628****7890.
  [/\+?\d{2,4}\*{2,}\d{1,4}\b/g, '[phone]'],
  // Nomor telepon dengan negara.
  [/\+\d{6,15}\b/g, '[phone]'],
  // Chat ID / nomor / ID pendek (6-15 digit). TikTok ID 19-digit tidak ter-redact.
  [/\b\d{6,15}\b/g, '[id]'],
]

export function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message || error.name
  if (typeof error === 'string') return error
  if (error && typeof error === 'object') {
    const maybe = error as { message?: unknown }
    if (typeof maybe.message === 'string') return maybe.message
  }
  return String(error)
}

export function redactText(input: unknown, maxLength = MAX_MESSAGE_LENGTH): string {
  let text = errorMessage(input)
  if (!text) return ''
  for (const [pattern, replacement] of RULES) text = text.replace(pattern, replacement)
  if (text.length > maxLength) text = text.slice(0, maxLength)
  return text
}