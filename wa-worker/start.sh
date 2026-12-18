#!/data/data/com.termux/files/usr/bin/sh
# Menjalankan worker terus-menerus; otomatis mulai ulang kalau berhenti.
cd "$(dirname "$0")"
termux-wake-lock 2>/dev/null
while true; do
  node --env-file=.env index.mjs
  code=$?
  # Kode 2 = perangkat dikeluarkan dari WhatsApp; ulang tidak ada gunanya.
  [ "$code" -eq 2 ] && echo "Berhenti: login ulang diperlukan (hapus folder auth)." && break
  echo "Worker berhenti (kode $code). Mulai ulang 10 detik lagi..."
  sleep 10
done
