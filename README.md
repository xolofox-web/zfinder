# 🎬 Zfinder (Alight Motion Preset Extractor)

Zfinder adalah aplikasi web **dan bot Telegram** untuk mengekstrak link preset Alight Motion dari tautan video TikTok atau Instagram. Antarmuka web memakai *Dark Mode* yang bersih dan responsif, lengkap dengan *Video Player* bawaan. Bot Telegram menyediakan fitur yang sama lewat chat, ditambah favorit, riwayat, QR, dan panel admin.

## ✨ Fitur Utama

### Web
- **Ekstraksi via URL Video**: tempel link TikTok, lalu dapatkan info video (views, likes, komentar), audio, dan link preset.
- **Pencarian Kata Kunci**: cari video preset berdasarkan judul lagu atau kata kunci tanpa menyalin link.
- **Proxy Video (Bypass Anti-Hotlink)**: video diputar langsung di web tanpa diblokir sistem keamanan TikTok.
- **Salin Link Sekali Klik**: tombol untuk menyalin URL preset Alight Motion ke clipboard.
- **UI/UX Premium**: Tailwind CSS, tema gelap, notifikasi Toast, dan transisi yang mulus.

### Bot Telegram
- **Cari dan ekstrak preset** lewat `/find` (dari link) dan `/search` (dari kata kunci).
- **QR Code** untuk link preset, dibuat langsung di server tanpa layanan eksternal.
- **Cek link preset** (`/cek`) untuk memastikan link masih aktif.
- **Favorit, riwayat, dan populer** per pengguna (`/favorit`, `/riwayat`, `/populer`).
- **Panel admin**: statistik, broadcast (langsung atau terjadwal), blokir pengguna, mode maintenance, dan laporan.
- **Sesi tersimpan di Supabase**, jadi aman dijalankan di serverless (Vercel).

## 🤖 Perintah Bot

| Perintah | Fungsi |
| --- | --- |
| `/start`, `/menu` | Menu utama |
| `/help` | Bantuan |
| `/find <link>` | Ekstrak preset dari link video |
| `/search <kata kunci>` | Cari video preset |
| `/cek <link>` | Periksa apakah link preset masih aktif |
| `/favorit`, `/fav` | Daftar favorit |
| `/riwayat`, `/history` | Riwayat pencarian |
| `/populer`, `/trending` | Preset populer |
| `/saran` | Kirim saran atau laporan |
| `/stop` | Hentikan sesi |
| `/myid` | Tampilkan ID Telegram kamu |

**Khusus admin** (ID harus ada di `TELEGRAM_ADMIN_IDS`, hanya lewat chat pribadi):
`/admin`, `/stats`, `/broadcast`, `/reports`, `/block`, `/unblock`, `/maint`, `/user`, `/jadwal`

## 🛠️ Teknologi

- **Framework**: [Next.js 14](https://nextjs.org/) (App Router)
- **Styling**: [Tailwind CSS](https://tailwindcss.com/)
- **Icons**: [Lucide React](https://lucide.dev/)
- **Database**: [Supabase](https://supabase.com/) (sesi, favorit, riwayat, statistik)
- **QR**: [qrcode](https://www.npmjs.com/package/qrcode)
- **Bahasa**: TypeScript
- **Deployment**: [Vercel](https://vercel.com/)

## 📁 Struktur Proyek

```
app/
  api/
    search/            GET  /api/search?q=kata_kunci
    find/              GET  /api/find?url=link_tiktok
    proxy-video/       GET  /api/proxy-video?url=link_mp4
    telegram/webhook/  POST webhook bot Telegram (route.ts)
    cron/sessions/     dipanggil cron-job.org tiap 5 menit
lib/
  zfinder-api.ts       klien ke API pusat (am.izzxd.my.id)
  bot-store.ts         penyimpanan Supabase
  telegram.ts          helper kirim pesan Telegram
  preset-health.ts     pengecekan link preset
  broadcast.ts         broadcast ke pengguna
  qr.ts                pembuat QR PNG
```

### Endpoint API

- `GET /api/search?q=kata_kunci`: daftar video TikTok berdasarkan kata kunci.
- `GET /api/find?url=link_tiktok`: data video (author, stats, music) dan daftar preset.
- `GET /api/proxy-video?url=link_mp4`: mem-proxy video dari server TikTok/Snaptik agar bisa diputar di browser (trik *Referer* dan *Range Headers*).
- `POST /api/telegram/webhook`: menerima update Telegram. Request ditolak jika header `x-telegram-bot-api-secret-token` tidak cocok dengan `TELEGRAM_WEBHOOK_SECRET`.
- `GET /api/cron/sessions`: mengirim pesan sesi berakhir dan menjalankan broadcast terjadwal.

## ⚙️ Environment Variables

Isi di **Vercel > Settings > Environment Variables** (atau di `.env.local` untuk lokal). **Jangan pernah commit file `.env`.**

| Variabel | Keterangan |
| --- | --- |
| `TELEGRAM_BOT_TOKEN` | Token bot dari @BotFather |
| `OWNER_CHAT_ID` | Chat ID Telegram owner untuk notifikasi error (production) |
| `TELEGRAM_WEBHOOK_SECRET` | String acak buatan sendiri, dipakai memverifikasi webhook |
| `TELEGRAM_ADMIN_IDS` | ID Telegram admin, dipisah koma (cek lewat `/myid`) |
| `NEXT_PUBLIC_APP_URL` | URL aplikasi, contoh `https://zfinder.domainkamu.com` |
| `SUPABASE_URL` | URL proyek Supabase |
| `SUPABASE_SERVICE_ROLE_KEY` | Service role key Supabase (rahasia, hanya untuk server) |

## 🚀 Deploy ke Vercel

1. Fork atau push repo ini ke akun GitHub kamu.
2. Di [vercel.com](https://vercel.com), pilih **Add New > Project**, impor repo, lalu isi semua environment variable di atas.
3. Siapkan tabel di Supabase sesuai kebutuhan `lib/bot-store.ts` (jalankan SQL-nya di SQL Editor).
4. (Opsional) Pasang domain sendiri di **Settings > Domains**. Disarankan memakai subdomain, misalnya `zfinder.domainkamu.com`.
5. Daftarkan webhook ke Telegram, ganti `<TOKEN>` dan `<SECRET>`:
   ```bash
   curl "https://api.telegram.org/bot<TOKEN>/setWebhook?url=https://domainkamu.com/api/telegram/webhook&secret_token=<SECRET>"
   ```
6. Cek webhook berhasil: buka `https://api.telegram.org/bot<TOKEN>/getWebhookInfo`. Kolom `last_error_message` harus kosong.
7. Di [cron-job.org](https://cron-job.org), buat job yang memanggil `https://domainkamu.com/api/cron/sessions` **setiap 5 menit**.

## 💻 Menjalankan Secara Lokal

```bash
git clone https://github.com/<username-kamu>/zfinder.git
cd zfinder
npm install
npm run dev
```

Buka `http://localhost:3000`. Bagian web bisa dites lokal. Untuk menguji bot Telegram secara lokal, webhook butuh alamat HTTPS publik (misalnya lewat tunnel), jadi lebih mudah dites di preview Vercel.

### Catatan untuk Termux (Android)

Next.js 14 tidak punya binary SWC untuk `android/arm64`, sehingga `npm run dev` gagal dengan `Failed to load SWC binary`. Solusi sementara: buat file `.babelrc` berisi `{"presets":["next/babel"]}`. **Hapus file itu sebelum push** (`rm .babelrc`), karena di Vercel SWC berjalan normal dan `.babelrc` akan menonaktifkannya.

## ⚠️ Catatan

- Data diambil dari API pihak ketiga (`am.izzxd.my.id`). Jika API itu berubah atau mati, fitur ekstraksi ikut terpengaruh.
- Fitur proxy video memakai bandwidth server, perhatikan kuota paket Vercel kamu.
- Pastikan penggunaan sesuai ketentuan layanan TikTok, Instagram, dan Telegram.
- Bot menyimpan ID Telegram dan riwayat penggunaan. Jaga data itu dan hapus bila pengguna memintanya.

## 📄 Lisensi

Tambahkan lisensi sesuai kebutuhan proyekmu.
# zfinder
