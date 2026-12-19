#!/data/data/com.termux/files/usr/bin/sh
# Kendali worker ZFinder:  sh zf.sh start | stop | restart | status | log | login
cd "$(dirname "$0")"
S=wa
running() { tmux has-session -t "$S" 2>/dev/null; }
stop() {
  tmux kill-session -t "$S" 2>/dev/null
  [ -f .worker.lock ] && kill "$(cat .worker.lock)" 2>/dev/null
  pkill -f "index.mjs" 2>/dev/null
  sleep 1; rm -f .worker.lock
  echo "Worker dihentikan."
}
case "$1" in
  start)
    running && { echo "Sudah jalan. Lihat: sh zf.sh log"; exit 0; }
    [ -f .env ] || { echo "Belum ada .env. Isi dulu: cp .env.example .env && nano .env"; exit 1; }
    pkill -f "index.mjs" 2>/dev/null; rm -f .worker.lock
    tmux new -d -s "$S" "sh start.sh 2>&1 | tee -a worker.log"
    echo "Worker jalan di latar belakang. Lihat log: sh zf.sh log" ;;
  stop) stop ;;
  restart) stop; sh zf.sh start ;;
  status)
    if running; then echo "JALAN"; [ -f .worker.lock ] && echo "PID $(cat .worker.lock)"; tail -n 5 worker.log 2>/dev/null; else echo "MATI"; fi ;;
  log) tail -n 40 -f worker.log ;;
  login) stop; node --env-file=.env index.mjs ;;  # login pertama / scan ulang, jalan di layar ini
  *) echo "Pakai: sh zf.sh start | stop | restart | status | log | login" ;;
esac
