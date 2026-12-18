// lib/link-guard.ts
// Penjaga link: hanya link video TikTok / Instagram yang diteruskan ke pencarian.
// Link lain ditolak dengan sopan, dan link yang menyamar (mirip TikTok/Instagram
// tapi bukan) diberi peringatan keras. Melindungi pengguna dan server dari
// penyalahgunaan (phishing, link internal/IP, dsb).
import { escapeHtml } from '@/lib/telegram'

// Domain resmi yang boleh diproses. Subdomain ikut diizinkan (vm.tiktok.com, dst).
const ALLOWED_DOMAINS = ['tiktok.com', 'instagram.com', 'instagr.am']

// Kata yang sering dipakai penyamar. Host yang memuatnya tapi BUKAN domain resmi
// dianggap mencurigakan.
const LOOKALIKE_WORDS = ['tiktok', 'instagram', 'instagr', 'tikt0k', 'lnstagram']

const MAX_URL_LEN = 500

export type GuardReason =
  | 'invalid' // bukan URL yang valid
  | 'protocol' // bukan http/https
  | 'credentials' // ada user:pass@ di dalam URL
  | 'ip' // host berupa alamat IP / localhost
  | 'port' // port tidak standar
  | 'lookalike' // menyerupai TikTok/Instagram tapi bukan
  | 'unsupported' // situs lain, bukan TikTok/Instagram
  | 'too_long'

export type GuardResult =
  | { ok: true; url: string }
  | { ok: false; reason: GuardReason; host: string; message: string }

function isAllowedHost(host: string): boolean {
  return ALLOWED_DOMAINS.some((d) => host === d || host.endsWith('.' + d))
}

function isIpOrLocal(host: string): boolean {
  if (host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) return true
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return true // IPv4
  if (host.includes(':') || host.startsWith('[')) return true // IPv6
  return false
}

// Memeriksa SATU link. Mengembalikan null kalau aman.
function inspect(raw: string): { reason: GuardReason; host: string } | null {
  const cleaned = raw.replace(/[)\]>.,;!?'"]+$/, '') // buang tanda baca di ujung
  if (cleaned.length > MAX_URL_LEN) return { reason: 'too_long', host: '' }

  let u: URL
  try {
    u = new URL(cleaned)
  } catch {
    return { reason: 'invalid', host: '' }
  }

  const host = u.hostname.toLowerCase().replace(/\.$/, '')
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return { reason: 'protocol', host }
  if (u.username || u.password) return { reason: 'credentials', host }
  if (isIpOrLocal(host)) return { reason: 'ip', host }
  if (u.port && u.port !== '80' && u.port !== '443') return { reason: 'port', host }

  if (isAllowedHost(host)) return null

  // Bukan domain resmi: cek apakah menyamar.
  const looksFake =
    host.includes('xn--') || // domain punycode (huruf mirip)
    LOOKALIKE_WORDS.some((w) => host.includes(w))
  return { reason: looksFake ? 'lookalike' : 'unsupported', host }
}

function buildMessage(reason: GuardReason, host: string): string {
  const h = host ? `<code>${escapeHtml(host)}</code>` : 'tidak diketahui'
  switch (reason) {
    case 'lookalike':
      return (
        '🚫 <b>Link mencurigakan</b>\n\n' +
        `Alamat ${h} <b>bukan</b> domain resmi TikTok atau Instagram, tapi mencoba terlihat mirip.\n\n` +
        '<blockquote>Link seperti ini sering dipakai untuk penipuan atau pencurian akun. ' +
        'Jangan dibuka dan jangan masukkan data apa pun di sana.</blockquote>\n\n' +
        'Salin ulang link langsung dari aplikasi TikTok / Instagram.'
      )
    case 'credentials':
    case 'ip':
    case 'port':
      return (
        '🚫 <b>Link tidak aman</b>\n\n' +
        'Link ini tidak mengarah ke alamat TikTok atau Instagram yang wajar, jadi tidak diproses.\n\n' +
        'Salin ulang link langsung dari aplikasi TikTok / Instagram.'
      )
    case 'too_long':
      return '⚠️ <b>Link terlalu panjang.</b>\nSalin ulang link video dari tombol <b>Bagikan</b> di TikTok / Instagram.'
    case 'protocol':
    case 'invalid':
      return '⚠️ <b>Link tidak valid.</b>\nPastikan linknya diawali <code>https://</code> dan salin utuh dari TikTok / Instagram.'
    default:
      return (
        '⚠️ <b>Link tidak didukung</b>\n\n' +
        `ZFinder hanya memproses video <b>TikTok</b> dan <b>Instagram</b>. Link yang kamu kirim berasal dari ${h}.\n\n` +
        '<blockquote>Kalau itu link preset Alight Motion, kirim saja linknya sendiri (tanpa link video) ' +
        'dan ZFinder akan mengecek apakah masih aktif.</blockquote>'
      )
  }
}

// Ambil link video yang aman dari teks pengguna.
// - Ada link TikTok/Instagram yang valid -> ok (link pertama yang aman dipakai).
// - Tidak ada -> tolak, dengan pesan sesuai alasan link pertama.
export function guardVideoUrl(text: string): GuardResult {
  const urls = text.match(/https?:\/\/\S+/gi) || []
  if (urls.length === 0) {
    return { ok: false, reason: 'invalid', host: '', message: buildMessage('invalid', '') }
  }

  let firstProblem: { reason: GuardReason; host: string } | null = null
  for (const raw of urls) {
    const problem = inspect(raw)
    if (!problem) return { ok: true, url: raw.replace(/[)\]>.,;!?'"]+$/, '') }
    if (!firstProblem) firstProblem = problem
  }

  // Kalau ada satu saja yang menyamar, itu yang diutamakan untuk peringatan.
  const worst =
    urls.map(inspect).find((p) => p?.reason === 'lookalike') || firstProblem!
  return { ok: false, reason: worst.reason, host: worst.host, message: buildMessage(worst.reason, worst.host) }
}
