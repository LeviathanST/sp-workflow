#!/usr/bin/env bash
# Install the Super Productivity workflow (opencode MCP proxy + plugin, command,
# skill, herdr panel mod). Assumes Super Productivity desktop, opencode and herdr-app
# are already installed; those are not installed here.
set -euo pipefail

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
UPSTREAM_REPO="subculture-collective/super-productivity-mcp"
UPSTREAM_PIN="1097c74ea4bdb87e688eeea4e7e92106ce519a29"
UPSTREAM_URL="https://github.com/${UPSTREAM_REPO}"
PLUGIN_ZIP="$REPO_DIR/sp-plugin/super-productivity-mcp-plugin-v0.2.0.zip"

BIN_DIR="${BIN_DIR:-$HOME/.local/bin}"
CONFIG_HOME="${XDG_CONFIG_HOME:-$HOME/.config}"
OPENCODE_CONFIG_DIR="$CONFIG_HOME/opencode"
HERDR_CONFIG_DIR="${HERDR_APP_HOME:-$CONFIG_HOME/herdr-app}"
DATA_DIR="${SP_MCP_DATA_DIR:-$HOME/.local/share/super-productivity-mcp}"
TOKEN_FILE="$CONFIG_HOME/superProductivity/local-rest-api-token"
STATE_DIR="${XDG_STATE_HOME:-$HOME/.local/state}/sp-workflow"
BACKUP_DIR="$STATE_DIR/backups/$(date +%Y%m%d-%H%M%S)"

DRY_RUN=0
REBUILD_SP_MCP=0
SKIP_OPENCODE=0
SKIP_HERDR=0

usage() {
  cat <<EOF
Usage: ./install.sh [options]

Installs the Super Productivity workflow files. Super Productivity desktop,
opencode and herdr-app must already be installed.

Options:
  --dry-run           show what would change, change nothing
  --rebuild-sp-mcp    rebuild sp-mcp from the pinned upstream commit even if present
  --skip-opencode     do not copy opencode plugin/command/skill or register the MCP server
  --skip-herdr        do not copy the herdr mod or patch herdr layout/keys
  --bin-dir <dir>     install binaries here (default: \$HOME/.local/bin)
  -h, --help          show this help

Environment:
  XDG_CONFIG_HOME, XDG_STATE_HOME, HERDR_APP_HOME, SP_MCP_DATA_DIR, BIN_DIR
EOF
}

while [ $# -gt 0 ]; do
  case "$1" in
    --dry-run) DRY_RUN=1 ;;
    --rebuild-sp-mcp) REBUILD_SP_MCP=1 ;;
    --skip-opencode) SKIP_OPENCODE=1 ;;
    --skip-herdr) SKIP_HERDR=1 ;;
    --bin-dir)
      shift
      [ $# -gt 0 ] || { echo "xx  --bin-dir needs a path" >&2; exit 2; }
      BIN_DIR="$1"
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "xx  unknown option: $1" >&2
      usage >&2
      exit 2
      ;;
  esac
  shift
done

log() { printf '==> %s\n' "$*"; }
warn() { printf '!!  %s\n' "$*" >&2; }
fail() { printf 'xx  %s\n' "$*" >&2; exit 1; }

backup_file() {
  local src="$1" label="$2"
  [ -f "$src" ] || return 0
  [ "$DRY_RUN" = 1 ] && return 0
  local dest="$BACKUP_DIR/$label"
  mkdir -p "$(dirname "$dest")"
  cp -p "$src" "$dest"
}

install_file() {
  local src="$1" dest="$2" mode="${3:-0644}"
  [ -f "$src" ] || fail "missing repo file: $src"
  if [ -f "$dest" ] && cmp -s "$src" "$dest"; then
    log "unchanged: $dest"
    return 0
  fi
  if [ "$DRY_RUN" = 1 ]; then
    log "[dry-run] copy $src -> $dest (mode $mode)"
    return 0
  fi
  mkdir -p "$(dirname "$dest")"
  backup_file "$dest" "${dest#"$HOME"/}"
  install -m "$mode" "$src" "$dest"
  log "installed: $dest"
}

# --- checks -----------------------------------------------------------------

command -v node >/dev/null 2>&1 || fail "node is required (runs sp-mcp-proxy and herdr patch)"
command -v curl >/dev/null 2>&1 || fail "curl is required"
if [ "$SKIP_OPENCODE" = 0 ]; then
  command -v opencode >/dev/null 2>&1 || fail "opencode is required (or pass --skip-opencode)"
fi

if [ "$DRY_RUN" = 0 ]; then
  mkdir -p "$BIN_DIR" "$DATA_DIR"
fi

# --- sp-mcp binary ----------------------------------------------------------

if [ -x "$BIN_DIR/sp-mcp" ] && [ "$REBUILD_SP_MCP" = 0 ]; then
  log "sp-mcp already at $BIN_DIR/sp-mcp (use --rebuild-sp-mcp to rebuild)"
else
  command -v go >/dev/null 2>&1 || fail "Go 1.22+ is required to build sp-mcp, or place the binary at $BIN_DIR/sp-mcp"
  command -v tar >/dev/null 2>&1 || fail "tar is required"
  log "building sp-mcp from ${UPSTREAM_REPO}@${UPSTREAM_PIN:0:7}"
  if [ "$DRY_RUN" = 1 ]; then
    log "[dry-run] curl tarball, go build -o $BIN_DIR/sp-mcp ./cmd/sp-mcp"
  else
    tmp="$(mktemp -d)"
    trap 'rm -rf "$tmp"' EXIT
    curl -fsSL "$UPSTREAM_URL/archive/${UPSTREAM_PIN}.tar.gz" | tar -xz -C "$tmp"
    ( cd "$tmp/super-productivity-mcp-${UPSTREAM_PIN}" && go build -trimpath -o "$BIN_DIR/sp-mcp" ./cmd/sp-mcp )
    rm -rf "$tmp"
    trap - EXIT
    log "built: $BIN_DIR/sp-mcp"
  fi
fi

# --- proxy ------------------------------------------------------------------

install_file "$REPO_DIR/bin/sp-mcp-proxy" "$BIN_DIR/sp-mcp-proxy" 0755

# --- opencode ---------------------------------------------------------------

if [ "$SKIP_OPENCODE" = 0 ]; then
  install_file "$REPO_DIR/opencode/plugins/sp-awareness.ts" "$OPENCODE_CONFIG_DIR/plugins/sp-awareness.ts"
  install_file "$REPO_DIR/opencode/commands/idea.md" "$OPENCODE_CONFIG_DIR/commands/idea.md"
  install_file "$REPO_DIR/opencode/skills/rpm-tasks/SKILL.md" "$OPENCODE_CONFIG_DIR/skills/rpm-tasks/SKILL.md"

  OPENCODE_CONFIG=""
  for candidate in "$OPENCODE_CONFIG_DIR/opencode.jsonc" "$OPENCODE_CONFIG_DIR/opencode.json"; do
    if [ -f "$candidate" ]; then
      OPENCODE_CONFIG="$candidate"
      break
    fi
  done

  if [ -n "$OPENCODE_CONFIG" ] && grep -q '"super-productivity"' "$OPENCODE_CONFIG"; then
    log "opencode MCP server super-productivity already configured in $OPENCODE_CONFIG"
  else
    mcp_args=(mcp add super-productivity --global)
    if [ "$BIN_DIR" != "$HOME/.local/bin" ]; then
      mcp_args+=(--env "SP_MCP_BIN=$BIN_DIR/sp-mcp")
    fi
    mcp_args+=(-- "$BIN_DIR/sp-mcp-proxy")
    if [ "$DRY_RUN" = 1 ]; then
      log "[dry-run] opencode ${mcp_args[*]}"
    else
      opencode "${mcp_args[@]}"
    fi
  fi
else
  log "skipping opencode (--skip-opencode)"
fi

# --- herdr ------------------------------------------------------------------

if [ "$SKIP_HERDR" = 0 ]; then
  if [ -d "$HERDR_CONFIG_DIR" ]; then
    install_file "$REPO_DIR/herdr/mods/sp-task/main.js" "$HERDR_CONFIG_DIR/mods/sp-task/main.js"
    install_file "$REPO_DIR/herdr/mods/sp-task/mod.json" "$HERDR_CONFIG_DIR/mods/sp-task/mod.json"

    if [ "$DRY_RUN" = 0 ] && command -v herdr-app >/dev/null 2>&1; then
      if HERDR_APP_HOME="$HERDR_CONFIG_DIR" herdr-app check "$HERDR_CONFIG_DIR/mods/sp-task" >/dev/null 2>&1; then
        log "herdr-app check: sp-task mod OK"
      else
        warn "herdr-app check failed for $HERDR_CONFIG_DIR/mods/sp-task; run: herdr-app check $HERDR_CONFIG_DIR/mods/sp-task"
      fi
    fi

    patch_herdr() {
      local kind="$1" target="$2"
      local rc=0
      if [ "$DRY_RUN" = 1 ]; then
        log "[dry-run] patch-herdr $kind $target"
        return 0
      fi
      SP_WORKFLOW_BACKUP_DIR="$BACKUP_DIR" node "$REPO_DIR/scripts/patch-herdr.mjs" "$kind" "$target" || rc=$?
      if [ "$rc" = 3 ]; then
        warn "manual step needed for herdr $kind (see message above)"
      elif [ "$rc" != 0 ]; then
        fail "patch-herdr $kind failed for $target"
      fi
    }

    KEYS_FILE="$HERDR_CONFIG_DIR/keys.json"
    if [ -f "$KEYS_FILE" ]; then
      patch_herdr keys "$KEYS_FILE"
    else
      warn "no $KEYS_FILE; bind layout.toggle:sp-task to a key manually (suggested: alt-s)"
    fi

    patched_layout=0
    for layout in "$HERDR_CONFIG_DIR"/layouts/*.json; do
      [ -f "$layout" ] || continue
      patched_layout=1
      patch_herdr layout "$layout"
    done
    if [ "$patched_layout" = 0 ]; then
      warn "no layout files in $HERDR_CONFIG_DIR/layouts; see herdr/patches/sp-task-column.json to add the panel manually"
    fi
  else
    warn "no herdr config at $HERDR_CONFIG_DIR; skipping herdr (pass --skip-herdr to silence)"
  fi
else
  log "skipping herdr (--skip-herdr)"
fi

# --- status -----------------------------------------------------------------

echo
if [ -r "$TOKEN_FILE" ]; then
  log "Local REST token found: $TOKEN_FILE"
else
  warn "Local REST token not found yet: $TOKEN_FILE"
fi

cat <<EOF

Workflow files installed.

$BACKUP_DIR

Two steps stay manual inside the Super Productivity app (settings live in its
IndexedDB; no script can toggle them):

1. Enable the Local REST API in Super Productivity settings. The app then
   writes $TOKEN_FILE
2. Upload the plugin zip: Settings -> Plugins -> Upload Plugin ->
   $PLUGIN_ZIP

Then open a new opencode session (or run \`opencode reload\`) and check:
  opencode mcp list
  herdr-app check "$HERDR_CONFIG_DIR/mods/sp-task"
EOF

if [ "$DRY_RUN" = 0 ] && [ -d "$BACKUP_DIR" ]; then
  log "backups written to $BACKUP_DIR"
fi
