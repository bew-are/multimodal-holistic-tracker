#!/bin/bash
# =====================================================================
#  MULTIMODAL HOLISTIC TRACKER - launcher
#  Works from wherever this folder is (no fixed paths).
#  1. starts the bridge (mht_bridge_max.js) with Node, unless Max ([mht]) already runs it
#  2. opens the tracker in Google Chrome (needed for Bluetooth / Web Serial)
# =====================================================================

DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$DIR" || exit 1
LOG="$DIR/launcher.log"
echo "=== $(date) ===" > "$LOG"

echo "======================================================="
echo "  MULTIMODAL HOLISTIC TRACKER"
echo "  Folder: $DIR"
echo "======================================================="

port_up() { lsof -nP -iTCP:"$1" -sTCP:LISTEN >/dev/null 2>&1; }

# --- find Node: PATH, nvm (newest), Homebrew, then the Node bundled with Max
find_node() {
    command -v node 2>/dev/null && return
    local nvm_node
    nvm_node=$(ls -d "$HOME"/.nvm/versions/node/*/bin/node 2>/dev/null | sort -V | tail -1)
    [ -n "$nvm_node" ] && { echo "$nvm_node"; return; }
    for p in /opt/homebrew/bin/node /usr/local/bin/node \
             "/Applications/Max.app/Contents/Resources/C74/packages/Node for Max/source/bin/osx/node/node"; do
        [ -x "$p" ] && { echo "$p"; return; }
    done
}
NODE_BIN="$(find_node)"

# --- already running? then the bridge will not open Chrome by itself
ALREADY_UP=0; port_up 8081 && ALREADY_UP=1


# --- 1. bridge
start_bridge() {   # $1 = port, $2 = script
    if port_up "$1"; then
        echo "  ✓ port $1 ready"
        return
    fi
    if [ -z "$NODE_BIN" ]; then
        echo "  ✗ port $1 not active and Node.js was not found: install Node.js (nodejs.org)."
        return
    fi
    echo "  • starting $2 with Node ($NODE_BIN)"
    nohup "$NODE_BIN" "$DIR/$2" >> "$LOG" 2>&1 &
    for i in $(seq 1 20); do port_up "$1" && break; sleep 0.25; done
    port_up "$1" && echo "  ✓ port $1 ready" || echo "  ✗ $2 did not start: see launcher.log"
}
start_bridge 8081 mht_bridge_max.js

# --- 2. tracker in Chrome (fallback: default browser)
URL="http://localhost:8081/tracker.html"
if port_up 8081 && [ "$ALREADY_UP" = "0" ]; then
    echo "• The bridge opens the tracker in Google Chrome."
elif port_up 8081; then
    if curl -s -m 3 -X POST -H 'Content-Type: application/json' -d '{}' http://127.0.0.1:8081/open-in-chrome | grep -q '"ok":true'; then
        :
    elif [ -d "/Applications/Google Chrome.app" ]; then
        open -a "Google Chrome" "$URL"
    else
        echo "  ! Google Chrome not found: opening the default browser (Bluetooth / serial may not work)."
        open "$URL"
    fi
else
    echo "✗ The tracker cannot open: nothing is listening on port 8081."
fi

echo "-------------------------------------------------------"
echo "Ready. In the tracker: Setup (⚙), choose the devices, then Play (▶)."
echo "Log: $LOG"
echo "You can close this window."
echo "-------------------------------------------------------"
