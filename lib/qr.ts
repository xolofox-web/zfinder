// lib/qr.ts
// Membuat gambar QR (PNG) dari sebuah teks / link, tanpa layanan eksternal.
// Dipakai bot untuk menampilkan QR di samping link preset.
import { toBuffer } from 'qrcode'

// Link yang terlalu panjang tidak muat / sulit dipindai, jadi QR dilewati.
const MAX_LEN = 1000

export async function makeQrPng(text: string): Promise<ArrayBuffer | null> {
  const value = text.trim()
  if (!value || value.length > MAX_LEN) return null
  try {
    const buf = await toBuffer(value, {
      type: 'png',
      errorCorrectionLevel: 'M',
      margin: 2, // pinggiran putih (quiet zone) supaya mudah dipindai
      width: 480,
      color: { dark: '#000000', light: '#ffffff' },
    })
    return new Uint8Array(buf).buffer as ArrayBuffer
  } catch {
    return null
  }
}
