#!/data/data/com.termux/files/usr/bin/sh
# Jalankan sekali di Termux: sh setup-termux.sh
set -e
cd "$(dirname "$0")"
pkg update -y
pkg upgrade -y
pkg install -y nodejs-lts git tmux
node -v
npm install --no-audit --no-fund
[ -f .env ] || cp .env.example .env
echo
echo "Selesai. Isi .env dulu (nano .env), lalu jalankan: tmux new -s wa 'sh start.sh'"
