#!/usr/bin/env bash
# 报警：弹窗 + 循环铃声。关掉弹窗（或超时）即停止铃声。
#
# 用法: alert.sh "标题" "正文"
# 环境变量:
#   ALERT_SOUND        铃声文件，默认 KDE 闹铃
#   ALERT_MAX_SECONDS  无人理会时的兜底响铃时长（秒），默认 300
#   ALERT_LOG          调试日志路径（可选）

set -u

TITLE="${1:-提醒}"
BODY="${2:-有情况}"
SOUND="${ALERT_SOUND:-/usr/share/sounds/freedesktop/stereo/alarm-clock-elapsed.oga}"
MAX_SECONDS="${ALERT_MAX_SECONDS:-300}"

log() { [ -n "${ALERT_LOG:-}" ] && echo "[$(date '+%m-%d %H:%M:%S')] $*" >> "$ALERT_LOG"; }

# ── 循环响铃（独立进程组，便于整组结束，含正在播放的 paplay）──
setsid bash -c '
    deadline=$(( $(date +%s) + '"$MAX_SECONDS"' ))
    while [ "$(date +%s)" -lt "$deadline" ]; do
        if command -v paplay >/dev/null 2>&1; then
            paplay "$0"
        elif command -v pw-play >/dev/null 2>&1; then
            pw-play "$0"
        else
            exit 1
        fi
        sleep 1
    done
' "$SOUND" >/dev/null 2>&1 &
SOUND_PGID=$!
log "ring start pgid=$SOUND_PGID"

stop_sound() {
    kill -TERM "-$SOUND_PGID" 2>/dev/null
    log "ring stop"
}
trap stop_sound EXIT INT TERM

# ── 弹窗（等用户点掉才返回）──
if command -v zenity >/dev/null 2>&1; then
    log "dialog open"
    zenity --info --title="$TITLE" --text="$BODY" \
           --width=480 --ok-label="知道了" --icon-name=dialog-warning 2>/dev/null
    log "dialog closed"
else
    log "no zenity, notify-send fallback"
    notify-send -u critical "$TITLE" "$BODY" 2>/dev/null || true
    wait "$SOUND_PGID"
fi

stop_sound
