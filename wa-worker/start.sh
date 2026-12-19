#!/data/data/com.termux/files/usr/bin/sh
# Menjalankan worker terus-menerus; otomatis mulai ulang kalau berhenti.
cd "$(dirname "$0")"
termux-wake-lock 2>/dev/null
while true; do
  node --env-file=.env index.mjs
  code=$?
  # 2 = perangkat dikeluarkan dari WhatsApp; 3 = ada worker lain / sesi direbut. Mengulang tidak berguna.
  [ "$code" -eq 2 ] && echo "Berhenti: login ulang diperlukan (hapus folder auth)." && break
  [ "$code" -eq 3 ] && echo "Berhenti: ada worker lain dengan nomor yang sama. Jalankan: sh zf.sh stop, lalu sh zf.sh start" && break
  echo "Worker berhenti (kode $code). Mulai ulang 10 detik lagi..."
  sleep 10
done
