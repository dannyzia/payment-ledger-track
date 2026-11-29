#!/usr/bin/env bash
# Run the physical-device Maestro suite against the connected Android handset.
#
#   tests/maestro/run-live-device.sh                       # all flows, in filename order
#   tests/maestro/run-live-device.sh tests/maestro/02_entry_form_and_breakdown.yaml
#
# Credentials come from the untracked .env.live-e2e file and are passed to Maestro as
# `-e` arguments. They are never echoed and never written into a flow.
#
# Handset-specific accommodations, each also documented in the flow headers:
#   * MIUI denies an activity start issued by the Maestro driver, so app state is cleared and
#     MainActivity started here over adb; the flows carry no `launchApp` step.
#   * `--no-reinstall-driver` skips Maestro's per-run driver reinstall, which MIUI's
#     "Install via USB" prompt otherwise cancels after about eight seconds. Install the
#     driver once by accepting that prompt (dev.mobile.maestro + dev.mobile.maestro.test).
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
ENV_FILE="$ROOT_DIR/.env.live-e2e"
ADB="${ANDROID_HOME:-$HOME/android-sdk}/platform-tools/adb"
APP_ID="com.cosmo.ledgertrack"
ACTIVITY="$APP_ID/.MainActivity"
OUT_DIR="$ROOT_DIR/test-results/maestro-device"

if [[ ! -f "$ENV_FILE" ]]; then
  echo "missing $ENV_FILE — copy the names from .env.example and fill the live credentials" >&2
  exit 2
fi

# dotenv strips one pair of surrounding quotes; a plain grep does not, and a quoted password
# reaches the login form with the quotes included. Strip one matching pair of either kind.
read_env() {
  local raw
  raw="$(grep -E "^$1=" "$ENV_FILE" | head -1 | cut -d= -f2-)"
  raw="${raw#\'}"
  raw="${raw%\'}"
  raw="${raw#\"}"
  raw="${raw%\"}"
  printf '%s' "$raw"
}

EMAIL="$(read_env E2E_LIVE_OWNER_EMAIL)"
PASSWORD="$(read_env E2E_LIVE_OWNER_PASSWORD)"

if [[ -z "$EMAIL" || -z "$PASSWORD" ]]; then
  echo "E2E_LIVE_OWNER_EMAIL / E2E_LIVE_OWNER_PASSWORD are empty in .env.live-e2e" >&2
  exit 2
fi

SERIAL="$("$ADB" devices | awk 'NR>1 && $2=="device" {print $1; exit}')"
if [[ -z "$SERIAL" ]]; then
  echo "no authorized adb device. Accept the 'Allow USB debugging' prompt on the phone." >&2
  "$ADB" devices -l >&2
  exit 3
fi

mkdir -p "$OUT_DIR"

# Clean first run, then hand the app to Maestro already in the foreground.
"$ADB" -s "$SERIAL" shell pm clear "$APP_ID" >/dev/null
"$ADB" -s "$SERIAL" shell input keyevent KEYCODE_WAKEUP >/dev/null 2>&1 || true
"$ADB" -s "$SERIAL" shell wm dismiss-keyguard >/dev/null 2>&1 || true
"$ADB" -s "$SERIAL" shell am start -n "$ACTIVITY" >/dev/null
sleep 8

cd "$ROOT_DIR"

# Flows share one device and one signed-in session (01 signs in, the rest build on it), so they
# must run strictly in filename order. `maestro test <dir>` dispatches the folder's flows
# concurrently against a single device, which makes 02 and 03 race 01 for the screen, so each
# flow is invoked in turn here instead.
TARGET="${1:-tests/maestro/}"
if [[ -d "$TARGET" ]]; then
  mapfile -t FLOWS < <(ls "$TARGET"/*.yaml | sort)
else
  FLOWS=("$TARGET")
fi

status=0
for flow in "${FLOWS[@]}"; do
  echo "==== $flow ===="
  maestro test "$flow" \
    --no-reinstall-driver \
    --test-output-dir "$OUT_DIR" \
    -e "MAESTRO_EMAIL=$EMAIL" \
    -e "MAESTRO_PASSWORD=$PASSWORD" || status=1
done

exit "$status"
