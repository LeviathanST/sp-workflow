#!/usr/bin/env bash
# Remove the OpenTodo workflow files installed by install.sh.
# Keeps backups and runtime data unless asked otherwise.
set -euo pipefail

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BIN_DIR="${BIN_DIR:-$HOME/.local/bin}"
CONFIG_HOME="${XDG_CONFIG_HOME:-$HOME/.config}"
OPENCODE_CONFIG_DIR="$CONFIG_HOME/opencode"
HERDR_CONFIG_DIR="${HERDR_APP_HOME:-$CONFIG_HOME/herdr-app}"
WORKFLOW_CONFIG_DIR="$CONFIG_HOME/todo-workflow"
DATA_DIR="${TODO_WORKFLOW_DATA_DIR:-$HOME/.local/share/todo-workflow}"
STATE_DIR="${XDG_STATE_HOME:-$HOME/.local/state}/todo-workflow"
BACKUP_DIR="$STATE_DIR/backups/uninstall-$(date +%Y%m%d-%H%M%S)"

DRY_RUN=0
SKIP_OPENCODE=0
SKIP_HERDR=0
PURGE_DATA=0
REMOVE_SP_MCP=0

usage() {
  cat <<EOF
Usage: ./uninstall.sh [options]

Removes the OpenTodo workflow files. Backups stay in
\$XDG_STATE_HOME/todo-workflow/backups unless you delete them yourself.

Options:
  --dry-run           show what would change, change nothing
  --skip-opencode     leave opencode config entries, old copies and MCP alone
  --skip-herdr        leave herdr mod, layout and keys alone
  --purge-data        also delete \$TODO_WORKFLOW_DATA_DIR (session bindings)
  --remove-sp-mcp     also delete the old sp-mcp binary if present
  --bin-dir <dir>     binaries live here (default: \$HOME/.local/bin)
  -h, --help          show this help

Environment:
  XDG_CONFIG_HOME, XDG_STATE_HOME, HERDR_APP_HOME, TODO_WORKFLOW_DATA_DIR,
  TODO_WORKFLOW_TOKEN_FILE, BIN_DIR
EOF
}

while [ $# -gt 0 ]; do
  case "$1" in
    --dry-run) DRY_RUN=1 ;;
    --skip-opencode) SKIP_OPENCODE=1 ;;
    --skip-herdr) SKIP_HERDR=1 ;;
    --purge-data) PURGE_DATA=1 ;;
    --remove-sp-mcp) REMOVE_SP_MCP=1 ;;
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
  rm -rf "$target"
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

remove_file "$BIN_DIR/ot-mcp-proxy"
remove_file "$BIN_DIR/sp-mcp-proxy"
if [ "$REMOVE_SP_MCP" = 1 ]; then
  remove_file "$BIN_DIR/sp-mcp"
else
  log "kept: $BIN_DIR/sp-mcp (use --remove-sp-mcp to delete)"
fi

# --- opencode ---------------------------------------------------------------

if [ "$SKIP_OPENCODE" = 0 ]; then
  # copies left by older installs

  remove_file "$OPENCODE_CONFIG_DIR/plugins/sp-awareness.ts"
  remove_file "$OPENCODE_CONFIG_DIR/plugins/sp-awareness"
  remove_file "$OPENCODE_CONFIG_DIR/commands/idea.md"
  remove_empty_dir "$OPENCODE_CONFIG_DIR/commands"
  remove_file "$OPENCODE_CONFIG_DIR/skills/rpm-tasks/SKILL.md"
  remove_file "$OPENCODE_CONFIG_DIR/skills/opentodo-mcp/SKILL.md"
  remove_empty_dir "$OPENCODE_CONFIG_DIR/skills/rpm-tasks"
  remove_empty_dir "$OPENCODE_CONFIG_DIR/skills/opentodo-mcp"
  remove_empty_dir "$OPENCODE_CONFIG_DIR/skills"

  for candidate in "$OPENCODE_CONFIG_DIR/opencode.jsonc" "$OPENCODE_CONFIG_DIR/opencode.json"; do
    [ -f "$candidate" ] || continue
    if [ "$DRY_RUN" = 1 ]; then
      log "[dry-run] remove skills, plugins, commands.idea and MCP server opentodo from $candidate"
    else
      TODO_WORKFLOW_BACKUP_DIR="$BACKUP_DIR" node "$REPO_DIR/scripts/patch-opencode-config.mjs" remove "$candidate" "$REPO_DIR"
      TODO_WORKFLOW_BACKUP_DIR="$BACKUP_DIR" node "$REPO_DIR/scripts/remove-opencode-mcp.mjs" "$candidate" opentodo
    fi
  done
else
  log "skipping opencode (--skip-opencode)"
fi

# --- herdr ------------------------------------------------------------------

if [ "$SKIP_HERDR" = 0 ]; then
  remove_file "$HERDR_CONFIG_DIR/mods/ot-task"
  remove_file "$HERDR_CONFIG_DIR/mods/sp-task"

  unpatch_herdr() {
    local kind="$1" target="$2"
    local rc=0
    if [ "$DRY_RUN" = 1 ]; then
      log "[dry-run] unpatch-herdr $kind $target"
      return 0
    fi
    TODO_WORKFLOW_BACKUP_DIR="$BACKUP_DIR" node "$REPO_DIR/scripts/patch-herdr.mjs" "$kind-remove" "$target" || rc=$?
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

# --- data and config --------------------------------------------------------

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

remove_file "$WORKFLOW_CONFIG_DIR/config.json"
remove_empty_dir "$WORKFLOW_CONFIG_DIR"

echo
if [ -d "$BACKUP_DIR" ]; then
  log "backups in $BACKUP_DIR"
else
  log "no config files needed a backup"
fi

cat <<EOF

OpenTodo server and its data are untouched. The token in your OpenTodo
settings stays valid until you revoke it (Settings -> Integrations -> API
tokens).

Runtime state in $DATA_DIR was kept unless you passed --purge-data.
Backups in $STATE_DIR/backups stay until you remove them.
EOF
