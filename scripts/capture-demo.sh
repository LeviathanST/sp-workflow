#!/usr/bin/env bash
# Record a herdr demo GIF from repeated `herdr-app shot` frames.
# Act out the demo while the script records; Ctrl+C ends early and still builds
# the GIF from the frames captured so far.
set -euo pipefail

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SECONDS_TOTAL=12
INTERVAL=0.3
CROP=""
OUT="$REPO_DIR/docs/assets/demo.gif"

usage() {
  cat <<EOF
Usage: ./scripts/capture-demo.sh [options]

Records frames with \`herdr-app shot\` for a number of seconds while you act out
the demo in herdr, then encodes a looping GIF with ffmpeg.

Options:
  --seconds <n>      how long to record (default: $SECONDS_TOTAL)
  --interval <s>     seconds between frames (default: $INTERVAL)
  --crop <geom>      optional ffmpeg crop, e.g. 552:1036:1362:26 for a 1920x1080
                     herdr window with the sp-task panel on the right
  --out <file>       GIF path (default: docs/assets/demo.gif)
  -h, --help         show this help

Needs: herdr-app, ffmpeg.
EOF
}

while [ $# -gt 0 ]; do
  case "$1" in
    --seconds)
      shift; [ $# -gt 0 ] || { echo "xx  --seconds needs a number" >&2; exit 2; }
      SECONDS_TOTAL="$1" ;;
    --interval)
      shift; [ $# -gt 0 ] || { echo "xx  --interval needs a number" >&2; exit 2; }
      INTERVAL="$1" ;;
    --crop)
      shift; [ $# -gt 0 ] || { echo "xx  --crop needs a geometry" >&2; exit 2; }
      CROP="$1" ;;
    --out)
      shift; [ $# -gt 0 ] || { echo "xx  --out needs a path" >&2; exit 2; }
      OUT="$1" ;;
    -h|--help)
      usage; exit 0 ;;
    *)
      echo "xx  unknown option: $1" >&2; usage >&2; exit 2 ;;
  esac
  shift
done

command -v herdr-app >/dev/null 2>&1 || { echo "xx  herdr-app is required" >&2; exit 1; }
command -v ffmpeg >/dev/null 2>&1 || { echo "xx  ffmpeg is required" >&2; exit 1; }

frames="$(mktemp -d "${TMPDIR:-/tmp}/sp-workflow-frames.XXXXXX")"
trap 'rm -rf "$frames"' EXIT

echo "Recording \`herdr-app shot\` every ${INTERVAL}s for ${SECONDS_TOTAL}s; act out the demo now (Ctrl+C builds the GIF from captured frames)."
count=0
end_at=$(( $(date +%s) + SECONDS_TOTAL ))
while [ "$(date +%s)" -lt "$end_at" ]; do
  count=$((count + 1))
  herdr-app shot "$frames/f$(printf '%04d' "$count").png" >/dev/null 2>&1 || true
  sleep "$INTERVAL"
done

if [ "$count" -eq 0 ]; then
  echo "xx  no frames captured" >&2
  exit 1
fi

fps="$(awk -v interval="$INTERVAL" 'BEGIN { fps = 1 / interval; printf "%.2f", fps }')"
vf="scale=440:-1:flags=lanczos"
if [ -n "$CROP" ]; then
  vf="crop=${CROP},${vf}"
fi
vf="${vf},split[s0][s1];[s0]palettegen=max_colors=128:stats_mode=diff[p];[s1][p]paletteuse=dither=bayer:bayer_scale=3:diff_mode=rectangle"

mkdir -p "$(dirname "$OUT")"
ffmpeg -y -loglevel error -framerate "$fps" -pattern_type glob -i "$frames/*.png" -vf "$vf" -loop 0 "$OUT"
echo "GIF written: $OUT (${count} frames)"
