#!/usr/bin/env bash
# Kanban MCP — web UI helper (one-shot start, stop, status, logs)
# Web UI on http://localhost:8221 ; reads the same SQLite as the MCP server.
set -euo pipefail

REPO_DIR="/Users/alarik/code/kanban-mcp"
DB_DIR="/Users/alarik/.kanban-mcp"
PORT=8221
PIDFILE="$REPO_DIR/.web-server.pid"
LOGFILE="$REPO_DIR/.web-server.log"

cmd="${1:-start}"

is_running() { [[ -f "$PIDFILE" ]] && kill -0 "$(cat "$PIDFILE" 2>/dev/null)" 2>/dev/null; }
port_taken() { lsof -iTCP:$PORT -sTCP:LISTEN -t >/dev/null 2>&1; }

case "$cmd" in
  start)
    if is_running; then echo "already running (pid $(cat "$PIDFILE")) → http://localhost:$PORT"; exit 0; fi
    if port_taken; then echo "port $PORT already in use by another process"; lsof -iTCP:$PORT -sTCP:LISTEN; exit 1; fi
    mkdir -p "$DB_DIR"
    cd "$REPO_DIR"
    MCP_KANBAN_DB_FOLDER_PATH="$DB_DIR" nohup node web-server/dist/index.js > "$LOGFILE" 2>&1 &
    echo $! > "$PIDFILE"
    # wait briefly for the listener
    for _ in $(seq 1 20); do port_taken && break; sleep 0.2; done
    if port_taken; then echo "started (pid $(cat "$PIDFILE")) → http://localhost:$PORT"; else echo "failed to start; see $LOGFILE"; exit 1; fi
    ;;
  stop)
    if is_running; then kill "$(cat "$PIDFILE")" 2>/dev/null || true; rm -f "$PIDFILE"; echo "stopped"; else echo "not running"; fi
    ;;
  status)
    if is_running; then echo "running (pid $(cat "$PIDFILE")) → http://localhost:$PORT"; else echo "not running"; fi
    ;;
  logs|log)
    tail -n "${2:-40}" "$LOGFILE" 2>/dev/null || echo "no log file"
    ;;
  restart)
    "$0" stop || true; "$0" start
    ;;
  *)
    echo "usage: $0 {start|stop|restart|status|logs [n]}" >&2; exit 2
    ;;
esac
