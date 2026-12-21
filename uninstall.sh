#!/usr/bin/env bash
# Remove the Super Productivity workflow files installed by install.sh.
# Keeps backups and runtime data unless asked otherwise.
set -euo pipefail

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BIN_DIR="${BIN_DIR:-$HOME/.local/bin}"
CONFIG_HOME="${XDG_CONFIG_HOME:-$HOME/.config}"
OPENCODE_CONFIG_DIR="$CONFIG_HOME/opencode"
HERDR_CONFIG_DIR="${HERDR_APP_HOME:-$CONFIG_HOME/herdr-app}"
DATA_DIR="${SP_MCP_DATA_DIR:-$HOME/.local/share/super-productivity-mcp}"
STATE_DIR="${XDG_STATE_HOME:-$HOME/.local/state}/sp-workflow"
BACKUP_DIR="$STATE_DIR/backups/uninstall-$(date +%Y%m%d-%H%M%S)"

DRY_RUN=0
SKIP_OPENCODE=0
SKIP_HERDR=0
REMOVE_SP_MCP=0
PURGE_DATA=0

usage() {
  cat <<EOF
Usage: ./uninstall.sh [options]

Removes the Super Productivity workflow files. Backups stay in
\$XDG_STATE_HOME/sp-workflow/backups unless you delete them yourself.

Options:
  --dry-run           show what would change, change nothing
  --skip-opencode     leave opencode plugin/command/skill/MCP entry alone
  --skip-herdr        leave herdr mod, layout and keys alone
  --remove-sp-mcp     also delete \$BIN_DIR/sp-mcp
  --purge-data        also delete \$SP_MCP_DATA_DIR (session bindings, bridge dirs)
  --bin-dir <dir>     binaries live here (default: \$HOME/.local/bin)
  -h, --help          show this help

Environment:
  XDG_CONFIG_HOME, XDG_STATE_HOME, HERDR_APP_HOME, SP_MCP_DATA_DIR, BIN_DIR
EOF
}

while [ $# -gt 0 ]; do
  case "$1" in
    --dry-run) DRY_RUN=1 ;;
    --skip-opencode) SKIP_OPENCODE=1 ;;
    --skip-herdr) SKIP_HERDR=1 ;;
    --remove-sp-mcp) REMOVE_SP_MCP=1 ;;
    --purge-data) PURGE_DATA=1 ;;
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

remove_file() {
  local target="$1"
  if [ ! -e "$target" ]; then
    log "absent: $target"
    return 0
  fi
  if [ "$DRY_RUN" = 1 ]; then
    log "[dry-run] remove $target"
    return 0
  fi
  backup_file "$target" "${target#"$HOME"/}"
  rm -f "$target"
  log "removed: $target"
}

remove_empty_dir() {
  local dir="$1"
  [ -d "$dir" ] || return 0
  if [ "$DRY_RUN" = 1 ]; then
    log "[dry-run] rmdir $dir (if empty)"
    return 0
  fi
  rmdir "$dir" 2>/dev/null || true
}

# --- binaries ---------------------------------------------------------------

remove_file "$BIN_DIR/sp-mcp-proxy"
if [ "$REMOVE_SP_MCP" = 1 ]; then
  remove_file "$BIN_DIR/sp-mcp"
else
  log "kept: $BIN_DIR/sp-mcp (use --remove-sp-mcp to delete)"
fi

# --- opencode ---------------------------------------------------------------

if [ "$SKIP_OPENCODE" = 0 ]; then
  remove_file "$OPENCODE_CONFIG_DIR/plugins/sp-awareness.ts"
  remove_file "$OPENCODE_CONFIG_DIR/commands/idea.md"
  remove_empty_dir "$OPENCODE_CONFIG_DIR/commands"
  remove_file "$OPENCODE_CONFIG_DIR/skills/rpm-tasks/SKILL.md"
  remove_empty_dir "$OPENCODE_CONFIG_DIR/skills/rpm-tasks"

  for candidate in "$OPENCODE_CONFIG_DIR/opencode.jsonc" "$OPENCODE_CONFIG_DIR/opencode.json"; do
    [ -f "$candidate" ] || continue
    if [ "$DRY_RUN" = 1 ]; then
      log "[dry-run] remove MCP server super-productivity from $candidate"
    else
      SP_WORKFLOW_BACKUP_DIR="$BACKUP_DIR" node "$REPO_DIR/scripts/remove-opencode-mcp.mjs" "$candidate" super-productivity
    fi
  done
else
  log "skipping opencode (--skip-opencode)"
fi

# --- herdr ------------------------------------------------------------------

if [ "$SKIP_HERDR" = 0 ]; then
  MOD_DIR="$HERDR_CONFIG_DIR/mods/sp-task"
  if [ -d "$MOD_DIR" ]; then
    if [ "$DRY_RUN" = 1 ]; then
      log "[dry-run] remove $MOD_DIR"
    else
      for f in "$MOD_DIR"/*; do
        [ -f "$f" ] || continue
        case "$(basename "$f")" in
          gpui-kit.d.ts|jsconfig.json) rm -f "$f" ;;
          *) backup_file "$f" "${f#"$HOME"/}"; rm -f "$f" ;;
        esac
      done
      rmdir "$MOD_DIR" 2>/dev/null || true
      log "removed: $MOD_DIR"
    fi
  else
    log "absent: $MOD_DIR"
  fi

  unpatch_herdr() {
    local kind="$1" target="$2"
    local rc=0
    if [ "$DRY_RUN" = 1 ]; then
      log "[dry-run] unpatch-herdr $kind $target"
      return 0
    fi
    SP_WORKFLOW_BACKUP_DIR="$BACKUP_DIR" node "$REPO_DIR/scripts/patch-herdr.mjs" "$kind-remove" "$target" || rc=$?
    if [ "$rc" != 0 ]; then
      fail "patch-herdr $kind-remove failed for $target"
    fi
  }

  KEYS_FILE="$HERDR_CONFIG_DIR/keys.json"
  if [ -f "$KEYS_FILE" ]; then
    unpatch_herdr keys "$KEYS_FILE"
  fi

  for layout in "$HERDR_CONFIG_DIR"/layouts/*.json; do
    [ -f "$layout" ] || continue
    unpatch_herdr layout "$layout"
  done
else
  log "skipping herdr (--skip-herdr)"
fi

# --- data -------------------------------------------------------------------

if [ "$PURGE_DATA" = 1 ]; then
  if [ -d "$DATA_DIR" ]; then
    if [ "$DRY_RUN" = 1 ]; then
      log "[dry-run] rm -rf $DATA_DIR"
    else
      rm -rf "$DATA_DIR"
      log "removed data dir: $DATA_DIR"
    fi
  else
    log "absent: $DATA_DIR"
  fi
else
  log "kept data dir: $DATA_DIR (use --purge-data to delete)"
fi

echo
if [ -d "$BACKUP_DIR" ]; then
  log "backups in $BACKUP_DIR"
else
  log "no config files needed a backup"
fi

cat <<EOF

Manual steps left inside Super Productivity (its settings live in IndexedDB):

1. Settings -> Plugins: remove the Super Productivity MCP plugin.
2. Settings: turn off the Local REST API.

Runtime state in $DATA_DIR was kept unless you passed --purge-data.
Backups in $STATE_DIR/backups stay until you remove them.
EOF
