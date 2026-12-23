#!/usr/bin/env bash
# Install the OpenTodo workflow (opencode MCP proxy + plugin, command,
# skill, herdr panel mod). Assumes OpenTodo server, opencode and herdr-app are
# already installed; those are not installed here.
set -euo pipefail

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

BIN_DIR="${BIN_DIR:-$HOME/.local/bin}"
CONFIG_HOME="${XDG_CONFIG_HOME:-$HOME/.config}"
OPENCODE_CONFIG_DIR="$CONFIG_HOME/opencode"
HERDR_CONFIG_DIR="${HERDR_APP_HOME:-$CONFIG_HOME/herdr-app}"
DATA_DIR="${TODO_WORKFLOW_DATA_DIR:-$HOME/.local/share/todo-workflow}"
WORKFLOW_CONFIG_DIR="$CONFIG_HOME/todo-workflow"
WORKFLOW_CONFIG="$WORKFLOW_CONFIG_DIR/config.json"
TOKEN_FILE="${TODO_WORKFLOW_TOKEN_FILE:-$CONFIG_HOME/opentodo/opencode-token}"
STATE_DIR="${XDG_STATE_HOME:-$HOME/.local/state}/todo-workflow"
BACKUP_DIR="$STATE_DIR/backups/$(date +%Y%m%d-%H%M%S)"

DRY_RUN=0
SKIP_OPENCODE=0
SKIP_HERDR=0

usage() {
  cat <<EOF
Usage: ./install.sh [options]

Installs the OpenTodo workflow files. OpenTodo server, opencode and herdr-app
must already be installed.

Options:
  --dry-run              show what would change, change nothing
  --skip-opencode        do not edit opencode.jsonc or register the MCP server
  --skip-herdr           do not copy the herdr mod or patch herdr layout/keys
  --bin-dir <dir>        install binaries here (default: \$HOME/.local/bin)
  --url <url>            OpenTodo base URL (default: existing config, else http://127.0.0.1:8080)
  --token-file <path>    file holding the OpenTodo agent token
                         (default: existing config, else \$XDG_CONFIG_HOME/opentodo/opencode-token)
  --previous-repo <dir>  also remove skills/plugins/commands entries pointing at
                         an older checkout of this repo (for the migration)
  -h, --help             show this help

Environment:
  XDG_CONFIG_HOME, XDG_STATE_HOME, HERDR_APP_HOME, TODO_WORKFLOW_DATA_DIR,
  TODO_WORKFLOW_URL, TODO_WORKFLOW_TOKEN_FILE, BIN_DIR
EOF
}

CONFIG_URL="${TODO_WORKFLOW_URL:-}"
CONFIG_TOKEN_FILE="${TODO_WORKFLOW_TOKEN_FILE:-}"
PREVIOUS_REPO=""

while [ $# -gt 0 ]; do
  case "$1" in
    --dry-run) DRY_RUN=1 ;;
    --skip-opencode) SKIP_OPENCODE=1 ;;
    --skip-herdr) SKIP_HERDR=1 ;;
    --bin-dir)
      shift
      [ $# -gt 0 ] || { echo "xx  --bin-dir needs a path" >&2; exit 2; }
      BIN_DIR="$1"
      ;;
    --url)
      shift
      [ $# -gt 0 ] || { echo "xx  --url needs a value" >&2; exit 2; }
      CONFIG_URL="$1"
      ;;
    --token-file)
      shift
      [ $# -gt 0 ] || { echo "xx  --token-file needs a path" >&2; exit 2; }
      CONFIG_TOKEN_FILE="$1"
      ;;
    --previous-repo)
      shift
      [ $# -gt 0 ] || { echo "xx  --previous-repo needs a path" >&2; exit 2; }
      PREVIOUS_REPO="$1"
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

# opencode now reads skills/plugin/command from the repo; an old copy beside the
# path entry loads twice (skill override, plugin twice).
remove_stale() {
  local target="$1"
  [ -e "$target" ] || return 0
  if [ "$DRY_RUN" = 1 ]; then
    log "[dry-run] remove stale copy $target"
    return 0
  fi
  backup_file "$target" "${target#"$HOME"/}"
  rm -rf "$target"
  log "removed stale copy: $target"
}

remove_legacy() {
  local label="$1" target="$2"
  [ -e "$target" ] || return 0
  if [ "$DRY_RUN" = 1 ]; then
    log "[dry-run] remove legacy $label: $target"
    return 0
  fi
  backup_file "$target" "${target#"$HOME"/}"
  rm -rf "$target"
  log "removed legacy $label: $target"
}

# --- resolve config -----------------------------------------------------------

if [ -z "$CONFIG_URL" ] && [ -f "$WORKFLOW_CONFIG" ]; then
  CONFIG_URL="$(node -e 'try{console.log(JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).url||"")}catch{}' "$WORKFLOW_CONFIG")"
fi
if [ -z "$CONFIG_TOKEN_FILE" ] && [ -f "$WORKFLOW_CONFIG" ]; then
  CONFIG_TOKEN_FILE="$(node -e 'try{console.log(JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).tokenFile||"")}catch{}' "$WORKFLOW_CONFIG")"
fi
CONFIG_URL="${CONFIG_URL:-http://127.0.0.1:8080}"
CONFIG_TOKEN_FILE="${CONFIG_TOKEN_FILE:-$TOKEN_FILE}"

# --- checks -----------------------------------------------------------------

command -v node >/dev/null 2>&1 || fail "node is required (runs ot-mcp-proxy and patch scripts)"
if [ "$SKIP_OPENCODE" = 0 ]; then
  command -v opencode >/dev/null 2>&1 || fail "opencode is required (or pass --skip-opencode)"
fi

if [ "$DRY_RUN" = 0 ]; then
  mkdir -p "$BIN_DIR" "$DATA_DIR"
fi

# --- config ------------------------------------------------------------------

desired_config() {
  node -e 'const [url, tokenFile, dataDir] = process.argv.slice(1); process.stdout.write(JSON.stringify({ url, tokenFile, dataDir }, null, 2) + "\n")' "$CONFIG_URL" "$CONFIG_TOKEN_FILE" "$DATA_DIR"
}

CURRENT_CONFIG=""
[ -f "$WORKFLOW_CONFIG" ] && CURRENT_CONFIG="$(cat "$WORKFLOW_CONFIG")"
NEW_CONFIG="$(desired_config)"
if [ "$CURRENT_CONFIG" = "$NEW_CONFIG" ]; then
  log "unchanged: $WORKFLOW_CONFIG"
elif [ "$DRY_RUN" = 1 ]; then
  log "[dry-run] write $WORKFLOW_CONFIG: url=$CONFIG_URL tokenFile=$CONFIG_TOKEN_FILE dataDir=$DATA_DIR"
else
  mkdir -p "$WORKFLOW_CONFIG_DIR"
  backup_file "$WORKFLOW_CONFIG" "todo-workflow/config.json"
  printf '%s' "$NEW_CONFIG" > "$WORKFLOW_CONFIG"
  chmod 0644 "$WORKFLOW_CONFIG"
  log "wrote: $WORKFLOW_CONFIG"
fi

# --- proxy ------------------------------------------------------------------

install_file "$REPO_DIR/bin/ot-mcp-proxy" "$BIN_DIR/ot-mcp-proxy" 0755
remove_legacy "proxy" "$BIN_DIR/sp-mcp-proxy"

# --- opencode ---------------------------------------------------------------

if [ "$SKIP_OPENCODE" = 0 ]; then
  remove_stale "$OPENCODE_CONFIG_DIR/plugins/sp-awareness.ts"
  remove_stale "$OPENCODE_CONFIG_DIR/plugins/sp-awareness"
  remove_stale "$OPENCODE_CONFIG_DIR/commands/idea.md"
  remove_stale "$OPENCODE_CONFIG_DIR/skills/rpm-tasks"
  if [ "$DRY_RUN" = 0 ]; then
    rmdir "$OPENCODE_CONFIG_DIR/commands" "$OPENCODE_CONFIG_DIR/skills" 2>/dev/null || true
  fi

  OPENCODE_CONFIG=""
  for candidate in "$OPENCODE_CONFIG_DIR/opencode.jsonc" "$OPENCODE_CONFIG_DIR/opencode.json"; do
    if [ -f "$candidate" ]; then
      OPENCODE_CONFIG="$candidate"
      break
    fi
  done
  if [ -z "$OPENCODE_CONFIG" ]; then
    OPENCODE_CONFIG="$OPENCODE_CONFIG_DIR/opencode.jsonc"
    if [ "$DRY_RUN" = 1 ]; then
      log "[dry-run] create $OPENCODE_CONFIG"
    else
      mkdir -p "$OPENCODE_CONFIG_DIR"
      printf '{\n  "$schema": "https://opencode.ai/config.json"\n}\n' > "$OPENCODE_CONFIG"
      log "created: $OPENCODE_CONFIG"
    fi
  fi

  if [ -n "$PREVIOUS_REPO" ] && [ "$DRY_RUN" = 0 ]; then
    TODO_WORKFLOW_BACKUP_DIR="$BACKUP_DIR" node "$REPO_DIR/scripts/patch-opencode-config.mjs" remove "$OPENCODE_CONFIG" "$PREVIOUS_REPO"
  fi

  if [ "$DRY_RUN" = 1 ]; then
    log "[dry-run] point skills, plugins, commands.idea in $OPENCODE_CONFIG at $REPO_DIR"
  else
    TODO_WORKFLOW_BACKUP_DIR="$BACKUP_DIR" node "$REPO_DIR/scripts/patch-opencode-config.mjs" apply "$OPENCODE_CONFIG" "$REPO_DIR"
  fi

  if [ "$DRY_RUN" = 1 ]; then
    log "[dry-run] remove MCP servers super-productivity and opentodo from $OPENCODE_CONFIG, then add opentodo -> $BIN_DIR/ot-mcp-proxy"
  else
    if grep -q '"super-productivity"' "$OPENCODE_CONFIG"; then
      TODO_WORKFLOW_BACKUP_DIR="$BACKUP_DIR" node "$REPO_DIR/scripts/remove-opencode-mcp.mjs" "$OPENCODE_CONFIG" super-productivity
    fi
    if grep -q '"opentodo"' "$OPENCODE_CONFIG" && grep -qF "$BIN_DIR/ot-mcp-proxy" "$OPENCODE_CONFIG"; then
      log "opencode MCP server opentodo already configured in $OPENCODE_CONFIG"
    else
      TODO_WORKFLOW_BACKUP_DIR="$BACKUP_DIR" node "$REPO_DIR/scripts/remove-opencode-mcp.mjs" "$OPENCODE_CONFIG" opentodo
      opencode mcp add opentodo --global -- "$BIN_DIR/ot-mcp-proxy"
    fi
  fi
else
  log "skipping opencode (--skip-opencode)"
fi

# --- herdr ------------------------------------------------------------------

if [ "$SKIP_HERDR" = 0 ]; then
  if [ -d "$HERDR_CONFIG_DIR" ]; then
    install_file "$REPO_DIR/herdr/mods/ot-task/main.js" "$HERDR_CONFIG_DIR/mods/ot-task/main.js"
    install_file "$REPO_DIR/herdr/mods/ot-task/mod.json" "$HERDR_CONFIG_DIR/mods/ot-task/mod.json"

    if [ "$DRY_RUN" = 0 ] && command -v herdr-app >/dev/null 2>&1; then
      if HERDR_APP_HOME="$HERDR_CONFIG_DIR" herdr-app check "$HERDR_CONFIG_DIR/mods/ot-task" >/dev/null 2>&1; then
        log "herdr-app check: ot-task mod OK"
      else
        warn "herdr-app check failed for $HERDR_CONFIG_DIR/mods/ot-task; run: herdr-app check $HERDR_CONFIG_DIR/mods/ot-task"
      fi
    fi

    patch_herdr() {
      local kind="$1" target="$2"
      local rc=0
      if [ "$DRY_RUN" = 1 ]; then
        log "[dry-run] patch-herdr $kind $target"
        return 0
      fi
      TODO_WORKFLOW_BACKUP_DIR="$BACKUP_DIR" node "$REPO_DIR/scripts/patch-herdr.mjs" "$kind" "$target" || rc=$?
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
      warn "no $KEYS_FILE; bind layout.toggle:ot-task to a key manually (suggested: alt-s)"
    fi

    patched_layout=0
    for layout in "$HERDR_CONFIG_DIR"/layouts/*.json; do
      [ -f "$layout" ] || continue
      patched_layout=1
      patch_herdr layout "$layout"
    done
    if [ "$patched_layout" = 0 ]; then
      warn "no layout files in $HERDR_CONFIG_DIR/layouts; see herdr/patches/ot-task-column.json to add the panel manually"
    fi
    remove_legacy "herdr mod" "$HERDR_CONFIG_DIR/mods/sp-task"
  else
    warn "no herdr config at $HERDR_CONFIG_DIR; skipping herdr (pass --skip-herdr to silence)"
  fi
else
  log "skipping herdr (--skip-herdr)"
fi

# --- status -----------------------------------------------------------------

echo
if [ -r "$CONFIG_TOKEN_FILE" ]; then
  log "OpenTodo token found: $CONFIG_TOKEN_FILE"
else
  warn "OpenTodo token not found yet: $CONFIG_TOKEN_FILE"
fi

if [ "$DRY_RUN" = 0 ] && command -v node >/dev/null 2>&1; then
  if node -e 'fetch(process.argv[1], { signal: AbortSignal.timeout(2000) }).then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))' "${CONFIG_URL%/}/api/v1/health"; then
    log "OpenTodo reachable at $CONFIG_URL"
  else
    warn "OpenTodo is not reachable at $CONFIG_URL"
  fi
fi

cat <<EOF

Workflow files installed.

$BACKUP_DIR

In OpenTodo (Settings -> AI -> AI apps):
1. Turn on "AI apps may connect".
2. For writes, turn on "AI may change tasks" and "Let AI apps and agents change my tasks".
3. Create an agent token (Can make changes) and store it in:
   $CONFIG_TOKEN_FILE
   with mode 0600, for example:
   umask 077; printf '%s' 'ot_...' > "$CONFIG_TOKEN_FILE"

Then open a new opencode session (or run \`opencode reload\`) and check:
  opencode mcp list
  herdr-app check "$HERDR_CONFIG_DIR/mods/ot-task"
EOF

if [ "$DRY_RUN" = 0 ] && [ -d "$BACKUP_DIR" ]; then
  log "backups written to $BACKUP_DIR"
fi
