# 🎬 Zfinder (Alight Motion Preset Extractor)

Zfinder adalah aplikasi web modern untuk mengekstrak link preset Alight Motion langsung dari tautan video TikTok atau Instagram. Aplikasi ini didesain dengan antarmuka *Dark Mode* yang bersih, minimalis, dan responsif, serta dilengkapi dengan *Video Player* bawaan.

## ✨ Fitur Utama

- **Ekstraksi via URL Video**: Tempel link TikTok dan dapatkan secara otomatis info video (views, likes, komentar), audio, dan link presetnya.
- **Pencarian Kata Kunci**: Cari video preset berdasarkan judul lagu atau kata kunci tanpa harus menyalin link.
- **Bypass Anti-Hotlink (Proxy Video)**: Video TikTok dapat diputar langsung di web tanpa diblokir oleh sistem keamanan TikTok.
- **Salin Link Sekali Klik**: Tombol khusus untuk menyalin URL preset Alight Motion ke clipboard.
- **UI/UX Premium**: Menggunakan Tailwind CSS dengan tema gelap, notifikasi Toast, dan transisi yang mulus.
- **Tanpa Database**: Data diambil secara *real-time* langsung dari API pihak ketiga, sehingga tidak memerlukan setup database (Supabase/MySQL).

## 🛠️ Teknologi yang Digunakan

- **Framework**: [Next.js 14](https://nextjs.org/) (App Router)
- **Styling**: [Tailwind CSS](https://tailwindcss.com/)
- **Icons**: [Lucide React](https://lucide.dev/)
- **Bahasa**: TypeScript
- **Deployment**: [Vercel](https://vercel.com/)

## 📁 Struktur API (Backend)

Aplikasi ini menggunakan Next.js API Routes untuk menjembatani frontend dengan API pusat (`am.izzxd.my.id`) dan untuk menyamarkan asal request video.

- `GET /api/search?q=kata_kunci` : Mengambil daftar video dari TikTok berdasarkan kata kunci.
- `GET /api/find?url=link_tiktok` : Mengambil data video (author, stats, music) dan daftar preset.
- `GET /api/proxy-video?url=link_mp4` : Mem-proxy video dari server TikTok/Snaptik agar bisa diputar di browser (menggunakan trik *Referer* dan *Range Headers*).

## 🚀 Cara Menjalankan Secara Lokal

1. **Clone repository ini:**
   ```bash
   git clone https://github.com/username/zfinder.git
   cd zfinder
