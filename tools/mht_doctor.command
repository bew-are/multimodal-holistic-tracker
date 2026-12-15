#!/bin/bash
# =====================================================================
#  MHT DOCTOR - finds why Max receives 0 messages from the tracker,
#  saves a backup of everything it touches, then repairs (asking first).
#
#  Run it on the computer where Max and the MHT folder are:
#     bash <(curl -fsSL https://raw.githubusercontent.com/bew-are/multimodal-holistic-tracker/claude/ecstatic-curie-1kjl0i/tools/mht_doctor.command)
#  or double-click it in Finder.
#
#  It never deletes anything:
#   - changed MHT files are put aside with "git stash" (git stash pop brings them back);
#   - routing.json and every patch are copied to the backup folder first;
#   - an older copy of a patch from Time Machine is saved NEXT TO the patch, never over it.
#  Report and backups: ~/Desktop/MHT_doctor_<date>/
# =====================================================================

STAMP="$(date +%Y%m%d_%H%M%S)"
OUT="$HOME/Desktop/MHT_doctor_$STAMP"
mkdir -p "$OUT" || { echo "Cannot create $OUT"; exit 1; }
REPORT="$OUT/report.txt"
exec > >(tee -a "$REPORT") 2>&1

say()  { echo "$@"; }
hr()   { echo "-------------------------------------------------------"; }
ask()  { # ask "question" -> 0 if yes
    local a
    if [ "$MHT_DOCTOR_YES" = 1 ]; then echo "$1 -> yes"; return 0; fi
    { : < /dev/tty; } 2>/dev/null || { echo "$1 -> skipped (no keyboard)"; return 1; }
    printf "%s [y/N] " "$1" > /dev/tty
    read -r a < /dev/tty
    echo "$1 -> ${a:-N}"
    case "$a" in s|S|si|SI|Si|y|Y|yes) return 0 ;; *) return 1 ;; esac
}
# JSON helper (JavaScript for Automation, built into macOS): jsget FILE EXPRESSION
jsget() {
    osascript -l JavaScript - "$1" "$2" <<'EOF' 2>/dev/null
function run(argv) {
    ObjC.import('Foundation');
    var s = $.NSString.stringWithContentsOfFileEncodingError(argv[0], $.NSUTF8StringEncoding, null);
    if (!s || s.isNil()) return '';
    var j = JSON.parse(ObjC.unwrap(s));
    var r = (new Function('j', 'return (' + argv[1] + ');'))(j);
    return (typeof r === 'object') ? JSON.stringify(r) : String(r);
}
EOF
}

say "======================================================="
say "  MHT DOCTOR  -  $(date)"
say "  Computer: $(scutil --get ComputerName 2>/dev/null || hostname)"
say "  Report and backups: $OUT"
say "======================================================="

# ---------------------------------------------------------------------
# 1. Which bridge is running, and from which folder
# ---------------------------------------------------------------------
hr; say "1. BRIDGE RUNNING ON PORT 8081"
PID8081="$(lsof -nP -tiTCP:8081 -sTCP:LISTEN 2>/dev/null | head -1)"
RUN_DIR=""
if [ -n "$PID8081" ]; then
    say "  process: $(ps -p "$PID8081" -o command= 2>/dev/null | cut -c1-300)"
    RUN_DIR="$(lsof -a -p "$PID8081" -d cwd -Fn 2>/dev/null | sed -n 's/^n//p' | head -1)"
    say "  folder:  $RUN_DIR"
    if ps -p "$PID8081" -o command= | grep -q 'Max.app'; then say "  -> it is the bridge inside Max"; else say "  -> it is NOT inside Max (started from the Terminal / start_mht.command)"; fi
else
    say "  nothing listens on 8081: open the Max patch that contains node.script mht_bridge_max.js"
fi
say ""
say "  all copies of the bridge running now:"
ps -axo pid=,command= | grep -i 'mht_bridge_max' | grep -v -e grep -e mht_doctor | cut -c1-300 | sed 's/^/    /'
[ -z "$(ps -axo command= | grep -i 'mht_bridge_max' | grep -v -e grep -e mht_doctor)" ] && say "    (none)"

# ---------------------------------------------------------------------
# 2. Live figures from the bridge
# ---------------------------------------------------------------------
hr; say "2. BRIDGE STATUS (10 seconds, keep the tracker running with the camera on)"
STATUS="$OUT/bridge_status.json"
REQ=""; SENT=""
if curl -s -m 3 http://127.0.0.1:8081/bridge/status -o "$STATUS"; then
    for i in 1 2 3 4 5; do
        sleep 2
        curl -s -m 3 http://127.0.0.1:8081/bridge/status -o "$STATUS"
        say "  insideMax=$(jsget "$STATUS" 'j.insideMax')  requests/s=$(jsget "$STATUS" 'j.flow&&j.flow.requestsPerSec')  sent/s=$(jsget "$STATUS" 'j.flow&&j.flow.sentPerSec')  unchanged/s=$(jsget "$STATUS" 'j.flow&&j.flow.unchangedPerSec')  skipped/s=$(jsget "$STATUS" 'j.flow&&j.flow.skippedPerSec')  pending=$(jsget "$STATUS" 'j.flow&&j.flow.pending')"
    done
    REQ="$(jsget "$STATUS" 'j.flow&&j.flow.requestsPerSec')"
    SENT="$(jsget "$STATUS" 'j.flow&&j.flow.sentPerSec')"
    case "$REQ" in ''|null|undefined) REQ=unknown ;; esac
    case "$SENT" in ''|null|undefined) SENT=unknown ;; esac
    say "  version: $(jsget "$STATUS" 'j.version')"
else
    say "  the bridge does not answer on http://127.0.0.1:8081"
fi

# ---------------------------------------------------------------------
# 3. MHT folders on this computer
# ---------------------------------------------------------------------
hr; say "3. MHT FOLDERS ON THIS COMPUTER"
LIST="$OUT/mht_folders.txt"
{ mdfind -name mht_bridge_max.js 2>/dev/null
  find "$HOME" -maxdepth 6 -name mht_bridge_max.js -not -path '*/Library/*' -not -path '*/.Trash/*' 2>/dev/null
} | grep -v '/.Trash/' | grep -v '/node_modules/' | grep '/mht_bridge_max.js$' | sort -u | sed 's#/mht_bridge_max.js$##' > "$LIST"
if [ ! -s "$LIST" ]; then say "  no mht_bridge_max.js found"; fi
while IFS= read -r d; do
    [ -z "$d" ] && continue
    mark=""; [ "$d" = "$RUN_DIR" ] && mark="   <- the one running now"
    say "  $d$mark"
    say "     mht_bridge_max.js modified: $(stat -f '%Sm' "$d/mht_bridge_max.js" 2>/dev/null)"
done < "$LIST"
[ "$(grep -c . "$LIST")" -gt 1 ] && say "  ! more than one copy: Max uses the first one in its search path, maybe not the one you think."

# ---------------------------------------------------------------------
# 4. What changed in each MHT folder (git) and routing.json
# ---------------------------------------------------------------------
hr; say "4. CHANGES IN THE MHT FOLDERS"
MUTED_TOTAL=0
while IFS= read -r d; do
    [ -z "$d" ] && continue
    say ""; say "  == $d"
    if git -C "$d" rev-parse --git-dir >/dev/null 2>&1; then
        say "  branch: $(git -C "$d" rev-parse --abbrev-ref HEAD)  commit: $(git -C "$d" log -1 --format='%h %ad %s' --date=short)"
        CH="$(git -C "$d" status --porcelain)"
        if [ -n "$CH" ]; then
            say "  files changed or added (not in GitHub):"
            echo "$CH" | sed 's/^/     /'
            safe="$(echo "$d" | tr '/ ' '__')"
            git -C "$d" diff HEAD > "$OUT/diff$safe.patch"
            say "  full diff saved: $OUT/diff$safe.patch"
        else
            say "  no changes compared to the last commit"
        fi
    else
        say "  (not a git folder: changes cannot be listed)"
    fi
    R="$d/routing.json"
    if [ -f "$R" ]; then
        n="$(jsget "$R" 'Object.keys(j).filter(function(k){return j[k]&&j[k].mute}).length')"
        t="$(jsget "$R" 'Object.keys(j).length')"
        say "  routing.json: $t entries, $n muted (modified $(stat -f '%Sm' "$R"))"
        [ "${n:-0}" -gt 0 ] 2>/dev/null && { MUTED_TOTAL=$((MUTED_TOTAL + n)); jsget "$R" 'Object.keys(j).filter(function(k){return j[k]&&j[k].mute}).slice(0,40)' | sed 's/^/     muted: /'; }
        jsget "$R" 'Object.keys(j).filter(function(k){return j[k]&&j[k].to}).map(function(k){return k+" -> "+j[k].to}).slice(0,40)' | sed 's/^/     renamed: /'
    fi
done < "$LIST"

# ---------------------------------------------------------------------
# 5. Max patches that load the bridge, and HOLISTIC-PARTICELLS
# ---------------------------------------------------------------------
hr; say "5. MAX PATCHES"
PATS="$OUT/patches.txt"
find "$HOME" -maxdepth 7 \( -name '*.maxpat' -o -name '*.maxhelp' -o -name '*.amxd' \) \
     -not -path '*/Library/*' -not -path '*/.Trash/*' -not -path '*/node_modules/*' 2>/dev/null > "$PATS"
say "  patches that start the bridge (node.script mht_bridge_max.js):"
BRIDGE_PATCHES=0
while IFS= read -r p; do
    if grep -q 'mht_bridge_max' "$p" 2>/dev/null; then
        BRIDGE_PATCHES=$((BRIDGE_PATCHES + 1))
        say "    $p   (modified $(stat -f '%Sm' "$p"))"
    fi
done < "$PATS"
[ "$BRIDGE_PATCHES" -gt 1 ] && say "  ! $BRIDGE_PATCHES patches start the bridge: if two are open, only the first gets port 8081."
say ""
say "  HOLISTIC-PARTICELLS:"
HP_LIST="$OUT/holistic_particells.txt"
grep -i 'holistic.particel' "$PATS" > "$HP_LIST"
if [ ! -s "$HP_LIST" ]; then say "    not found in your home folder"; fi
while IFS= read -r p; do
    [ -z "$p" ] && continue
    say "    $p"
    say "       modified: $(stat -f '%Sm' "$p")   size: $(stat -f '%z' "$p") bytes"
    cp -p "$p" "$OUT/$(basename "$p").current_copy" 2>/dev/null
    grep -q 'mht_bridge_max' "$p" && say "       contains node.script mht_bridge_max.js"
    grep -q 'mht_rec_L' "$p" && say "       contains send~ mht_rec_L" || say "       ! send~ mht_rec_L not found (Max audio for REC)"
    grep -q 'rec_level' "$p" && say "       sends rec_level to the bridge"
done < "$HP_LIST"

# ---------------------------------------------------------------------
# 6. Diagnosis
# ---------------------------------------------------------------------
hr; say "6. DIAGNOSIS"
if [ -z "$REQ" ]; then
    say "  * The bridge is not answering: open the Max patch with node.script mht_bridge_max.js and run this again."
elif [ "$REQ" = "unknown" ]; then
    say "  * The bridge has just started: wait 5 seconds and run this again."
elif false; then
    say "  * The bridge is not answering: open the Max patch with node.script mht_bridge_max.js and run this again."
elif [ "${REQ:-0}" = "0" ]; then
    say "  * The TRACKER sends nothing to the bridge (requests/s = 0)."
    say "    Start the camera in the tracker (Play) and check that the tracker tab is http://localhost:8081/tracker.html."
    say "    If the tracker file was changed (point 4), restoring it (point 7) fixes this."
elif [ "${SENT:-0}" = "0" ] && [ "$MUTED_TOTAL" -gt 0 ]; then
    say "  * The tracker sends data, but routing.json mutes $MUTED_TOTAL messages: if they are the ones the tracker sends, nothing goes out to Max."
elif [ "${SENT:-0}" = "0" ]; then
    say "  * The tracker sends data but the bridge passes nothing to Max: the bridge file was probably changed (point 4)."
else
    say "  * The bridge sends $SENT messages/s to Max. If HOLISTIC-PARTICELLS still gets nothing,"
    say "    its [route] names no longer match what the bridge sends (renamed in routing.json, or the patch was changed)."
fi

# ---------------------------------------------------------------------
# 7. Repairs (each one asks first)
# ---------------------------------------------------------------------
hr; say "7. REPAIRS"
while IFS= read -r d; do
    [ -z "$d" ] && continue
    if git -C "$d" rev-parse --git-dir >/dev/null 2>&1 && [ -n "$(git -C "$d" status --porcelain --untracked-files=no)" ]; then
        if ask "  Put aside the changes in $d and go back to the GitHub version? (new files stay; 'git stash pop' undoes it)"; then
            git -C "$d" stash push -m "MHT doctor $STAMP" && say "    done: changes saved in git stash \"MHT doctor $STAMP\""
        fi
    fi
    R="$d/routing.json"
    if [ -f "$R" ]; then
        n="$(jsget "$R" 'Object.keys(j).filter(function(k){return j[k]&&j[k].mute}).length')"
        if [ "${n:-0}" -gt 0 ] 2>/dev/null && ask "  Unmute the $n muted messages in $R? (renames are kept, a copy is saved)"; then
            cp -p "$R" "$OUT/routing.json.$(echo "$d" | tr '/ ' '__').bak"
            osascript -l JavaScript - "$R" >/dev/null <<'EOF'
function run(argv) {
    ObjC.import('Foundation');
    var j = JSON.parse(ObjC.unwrap($.NSString.stringWithContentsOfFileEncodingError(argv[0], $.NSUTF8StringEncoding, null)));
    var o = {};
    Object.keys(j).forEach(function (k) { if (j[k] && j[k].to) o[k] = { to: j[k].to, mute: false }; });
    $(JSON.stringify(o, null, 2)).writeToFileAtomicallyEncodingError(argv[0], true, $.NSUTF8StringEncoding, null);
    return 'ok';
}
EOF
            say "    done: the bridge reads routing.json at start, so click \"script stop\" then \"script start\" in the patch."
        fi
    fi
done < "$LIST"

# HOLISTIC-PARTICELLS: look for an older copy in Time Machine and put it NEXT to the current one
while IFS= read -r p; do
    [ -z "$p" ] && continue
    BACKUPS="$(tmutil listbackups 2>/dev/null)"
    if [ -z "$BACKUPS" ]; then
        say "  Time Machine: no backup reachable (disk not connected, or Terminal needs Full Disk Access) for $(basename "$p")"
        continue
    fi
    found=""
    # newest backup first; take the newest copy that differs from the current file
    while IFS= read -r b; do
        for cand in "$b$p" "$b"/*"$p"; do
            if [ -f "$cand" ] && ! cmp -s "$cand" "$p"; then found="$cand"; break 2; fi
        done
    done <<< "$(echo "$BACKUPS" | sort -r)"
    if [ -n "$found" ]; then
        say "  Time Machine has an earlier version of $(basename "$p"): $found ($(stat -f '%Sm' "$found"))"
        dst="${p%.*} (before $STAMP).${p##*.}"
        if ask "  Save it as \"$(basename "$dst")\" next to the current patch? (the current patch is not touched)"; then
            cp -p "$found" "$dst" && say "    saved: $dst  - open it in Max and compare with the current one"
        fi
    else
        say "  Time Machine: no copy of $(basename "$p") different from the current one"
    fi
done < "$HP_LIST"

hr
say "Done. Report: $REPORT"
say "If Max still gets 0 messages, send the report to Claude."
open "$OUT" 2>/dev/null
