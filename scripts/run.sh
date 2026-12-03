#!/usr/bin/env bash
# Keep the platform server alive: restart on crash. Usage: bash scripts/run.sh [port]
set -u
cd "$(dirname "$0")/.."
PORT="${1:-4174}"
while true; do
	node --experimental-strip-types src/main.ts >> logs/platform.log 2>&1 &
	PID=$!
	wait $PID 2>/dev/null
	echo "[run.sh] server exited (code $?) at $(date -Is); restarting in 2s" >> logs/platform.log
	sleep 2
done
