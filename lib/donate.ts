// lib/donate.ts
// Fitur donasi: pesan, tombol, dan helper untuk menempelkan tombol donasi ke keyboard lain.
// Halaman donasi ada di website sendiri (QRIS, OVO, DANA, GoPay, VA BCA / Mandiri).

// Bisa diganti lewat env DONATE_URL (mis. ke halaman khusus) tanpa ubah kode.
export const DONATE_URL = process.env.DONATE_URL || 'https://zyxellvar.my.id'

export const DONATE_TEXT = `💖 <b>DUKUNG ZFINDER</b>

ZFinder bisa dipakai gratis dan akan tetap begitu. Kalau bot ini terbantu, kamu boleh ikut membantu biaya server dan pengembangannya lewat donasi.

<blockquote>✅ Sukarela, tidak ada fitur yang dikunci
💳 QRIS, OVO, DANA, GoPay, dan Virtual Account BCA / Mandiri
🙏 Berapa pun nominalnya sangat berarti</blockquote>

<i>Donasi tidak dapat dikembalikan. Baca syarat dan ketentuan di halaman donasi.</i>`

type InlineKeyboard = { inline_keyboard: Array<Array<Record<string, unknown>>> }

export function donateButton() {
  return { text: '💖 Donasi', url: DONATE_URL }
}

// Keyboard khusus pesan donasi.
export function donateKeyboard(): InlineKeyboard {
  return { inline_keyboard: [[{ text: '💖 Buka Halaman Donasi', url: DONATE_URL }]] }
}

// Salinan keyboard lain + satu baris tombol donasi di bawahnya.
export function withDonate(menu: InlineKeyboard): InlineKeyboard {
  return { inline_keyboard: [...menu.inline_keyboard, [donateButton()]] }
}
