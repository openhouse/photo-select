#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
TARGET_DIR="$(pwd)"

paired=false
for arg in "$@"; do
  case "${arg%%=*}" in
    --second-model|--second-reasoning-effort|--selection|--schedule|--workspace|--people-file|--review)
      paired=true ;;
  esac
done

# Route this opt-in feature to the configured worktree, preserving the caller cwd.
for arg in "$@"; do
  if [ "$arg" = "--github-all" ] && [ "$paired" = false ]; then
    checkout="$(git -C "$SCRIPT_DIR" config --local --get photoSelect.knowledgeCheckout 2>/dev/null || true)"
    if [ -n "$checkout" ] && [ "$checkout" != "$SCRIPT_DIR" ]; then
      if [ ! -f "$checkout/photo-select-here.sh" ]; then
        echo "Photo Select GitHub checkout is unavailable: $checkout" >&2
        exit 1
      fi
      SCRIPT_DIR="$checkout"
    fi
    break
  fi
done

# Report the same resolved checkout that would handle the request, without starting a run.
for arg in "$@"; do
  if [ "$arg" = "--print-checkout" ]; then
    (cd "$SCRIPT_DIR" && pwd -P)
    exit 0
  fi
done

# Load nvm if available
if [ -z "${NVM_DIR:-}" ]; then
  if [ -d "$HOME/.nvm" ]; then
    export NVM_DIR="$HOME/.nvm"
  fi
fi
if [ -n "${NVM_DIR:-}" ] && [ -s "$NVM_DIR/nvm.sh" ]; then
  . "$NVM_DIR/nvm.sh"
fi

# Use Node version from .nvmrc if nvm is available
if command -v nvm >/dev/null 2>&1; then
  if ! nvm use "$(cat "$SCRIPT_DIR/.nvmrc")" >/dev/null 2>&1; then
    echo "nvm: Node $(cat "$SCRIPT_DIR/.nvmrc") not installed; using system node $(node --version)" >&2
  fi
fi

cd "$SCRIPT_DIR"

# Optional memory tweak for large batches
if [ -n "${PHOTO_SELECT_MAX_OLD_SPACE_MB:-}" ]; then
  export NODE_OPTIONS="${NODE_OPTIONS:-} --max-old-space-size=${PHOTO_SELECT_MAX_OLD_SPACE_MB}"
fi


if [ "${1:-}" = "pair" ] && [ "${2:-}" = "finder" ]; then
  shift 2
  cd "$TARGET_DIR"
  exec node "$SCRIPT_DIR/scripts/pair-finder.mjs" "$@"
fi

if [ "${1:-}" = "pair" ] && [ "${2:-}" = "readback" ]; then
  shift 2
  cd "$TARGET_DIR"
  exec node "$SCRIPT_DIR/scripts/pair-readback.mjs" "$@"
fi

# libuv reads this once. Leave ordinary invocations unchanged.
if [ "$paired" = true ] || [ "${1:-}" = "pair" ]; then
  profile=""
  previous=""
  for arg in "$@"; do
    if [ "$previous" = "--resource-profile" ]; then profile="$arg"; fi
    case "$arg" in --resource-profile=*) profile="${arg#*=}" ;; esac
    previous="$arg"
  done
  case "$profile" in
    interactive) export UV_THREADPOOL_SIZE="${UV_THREADPOOL_SIZE:-8}" ;;
    balanced|intensive) export UV_THREADPOOL_SIZE="${UV_THREADPOOL_SIZE:-16}" ;;
  esac
fi

if [ "${1:-}" = "pair" ]; then
  export DOTENV_CONFIG_PATH="$SCRIPT_DIR/.env"
  cd "$TARGET_DIR"
  exec node "$SCRIPT_DIR/src/index.js" "$@"
fi

if [ "${1:-}" = "study" ]; then
  cd "$TARGET_DIR"
  exec node "$SCRIPT_DIR/src/index.js" "$@"
fi

if [ "$paired" = true ]; then
  export DOTENV_CONFIG_PATH="$SCRIPT_DIR/.env"
  cd "$TARGET_DIR"
fi

dir_specified=false
for arg in "$@"; do
  case "$arg" in
    -d|--dir|--dir=*|-d=*)
      dir_specified=true
      break
      ;;
  esac
done

if [ "$dir_specified" = true ]; then
  exec node "$SCRIPT_DIR/src/index.js" "$@"
else
  exec node "$SCRIPT_DIR/src/index.js" "$@" --dir "$TARGET_DIR"
fi
