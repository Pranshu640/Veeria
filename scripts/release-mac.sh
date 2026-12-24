#!/usr/bin/env bash
# Builds a signed, notarized, stapled veeria .dmg for sharing (VEE-065).
#
#   scripts/release-mac.sh            # full release: build, sign, notarize, staple, verify
#   scripts/release-mac.sh --check    # only check that signing + notary credentials are set up
#
# Needs, on this Mac (see docs/release-mac.md for the one-time setup):
#   1. A "Developer ID Application" certificate in the login keychain.
#   2. Notary credentials, one of:
#        a. a notarytool keychain profile named "veeria-notary"  (recommended)
#        b. APPLE_API_KEY + APPLE_API_ISSUER + APPLE_API_KEY_PATH (App Store Connect API key)
#   3. Xcode command line tools (xcrun notarytool, stapler).
#
# No secret is ever read from or written to the repo. Optional, non-secret
# overrides can go in a git-ignored .env.signing at the repo root:
#   APPLE_SIGNING_IDENTITY="Developer ID Application: Name (TEAMID)"
#   NOTARY_PROFILE=veeria-notary

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TAURI_DIR="$ROOT/apps/desktop/src-tauri"
OUT_DIR="$ROOT/release"
CHECK_ONLY=0
[[ "${1:-}" == "--check" ]] && CHECK_ONLY=1

say()  { printf '\033[1m==> %s\033[0m\n' "$*"; }
warn() { printf '\033[33mwarning:\033[0m %s\n' "$*" >&2; }
die()  { printf '\033[31merror:\033[0m %s\n' "$*" >&2; exit 1; }

[[ "$(uname -s)" == "Darwin" ]] || die "signing and notarization only run on macOS"
command -v xcrun >/dev/null || die "Xcode command line tools are missing: run xcode-select --install"
xcrun --find notarytool >/dev/null 2>&1 || die "notarytool is missing: update Xcode or the command line tools"

if [[ -f "$ROOT/.env.signing" ]]; then
  # shellcheck disable=SC1091
  set -a; source "$ROOT/.env.signing"; set +a
fi

# --- 1. Signing identity ----------------------------------------------------
if [[ -z "${APPLE_SIGNING_IDENTITY:-}" ]]; then
  ids="$(security find-identity -v -p codesigning | sed -n 's/.*"\(Developer ID Application: .*\)"/\1/p' | sort -u)"
  count="$(printf '%s' "$ids" | grep -c . || true)"
  [[ "$count" -ge 1 ]] || die "no \"Developer ID Application\" certificate in your keychain. See docs/release-mac.md, step 1."
  [[ "$count" -eq 1 ]] || die "several Developer ID certificates found; set APPLE_SIGNING_IDENTITY in .env.signing to one of:
$ids"
  APPLE_SIGNING_IDENTITY="$ids"
fi
TEAM_ID="$(sed -n 's/.*(\([A-Z0-9]\{10\}\))$/\1/p' <<<"$APPLE_SIGNING_IDENTITY")"
[[ -n "$TEAM_ID" ]] || die "could not read the Team ID from \"$APPLE_SIGNING_IDENTITY\""
export APPLE_SIGNING_IDENTITY
say "Signing as: $APPLE_SIGNING_IDENTITY"

# --- 2. Notary credentials ---------------------------------------------------
NOTARY_PROFILE="${NOTARY_PROFILE:-veeria-notary}"
NOTARY_ARGS=()
if [[ -n "${APPLE_API_KEY:-}" && -n "${APPLE_API_ISSUER:-}" && -n "${APPLE_API_KEY_PATH:-}" ]]; then
  [[ -r "$APPLE_API_KEY_PATH" ]] || die "APPLE_API_KEY_PATH ($APPLE_API_KEY_PATH) is not a readable file"
  NOTARY_ARGS=(--key "$APPLE_API_KEY_PATH" --key-id "$APPLE_API_KEY" --issuer "$APPLE_API_ISSUER")
  xcrun notarytool history "${NOTARY_ARGS[@]}" >/dev/null 2>&1 || die "Apple rejected the API key $APPLE_API_KEY; check the key ID, issuer ID and .p8 file"
  say "Notarizing with App Store Connect API key $APPLE_API_KEY"
elif xcrun notarytool history --keychain-profile "$NOTARY_PROFILE" >/dev/null 2>&1; then
  NOTARY_ARGS=(--keychain-profile "$NOTARY_PROFILE")
  say "Notarizing with keychain profile \"$NOTARY_PROFILE\""
else
  die "no notary credentials. Run this once (it asks for an app-specific password and keeps it in your keychain):
  xcrun notarytool store-credentials $NOTARY_PROFILE --apple-id <your Apple ID email> --team-id $TEAM_ID
See docs/release-mac.md, step 2."
fi
# Tauri notarizes on its own when it sees these env vars; we notarize with
# notarytool ourselves (NOTARY_ARGS keeps what we need), so hide them from it.
unset APPLE_ID APPLE_PASSWORD APPLE_TEAM_ID APPLE_API_KEY APPLE_API_ISSUER APPLE_API_KEY_PATH

if [[ $CHECK_ONLY -eq 1 ]]; then
  say "Setup looks good. Team ID $TEAM_ID. Run scripts/release-mac.sh to build."
  exit 0
fi

# --- 3. Build and sign -------------------------------------------------------
# Tauri signs the app and the OpenCode sidecar with the identity above,
# using hardened runtime and src-tauri/Entitlements.plist.
say "Fetching OpenCode and TypeScript for the bundle"
node "$ROOT/scripts/fetch-opencode.mjs"
node "$ROOT/scripts/fetch-typescript.mjs"

# Anything executable inside Resources is not signed by Tauri, and the notary
# service rejects unsigned Mach-O files. Sign them in place first.
say "Signing native files inside bundled resources"
while IFS= read -r -d '' f; do
  if file -b "$f" | grep -q 'Mach-O'; then
    echo "   $f"
    codesign --force --timestamp --options runtime --sign "$APPLE_SIGNING_IDENTITY" "$f"
  fi
done < <(find "$TAURI_DIR/resources" -type f \( -perm -u+x -o -name '*.node' -o -name '*.dylib' -o -name '*.so' \) -print0)

say "Building veeria (tauri build, signed .app)"
(cd "$ROOT/apps/desktop" && pnpm exec tauri build --config src-tauri/tauri.bundle.conf.json --bundles app)

BUNDLE_DIR="$TAURI_DIR/target/release/bundle"
APP="$(find "$BUNDLE_DIR/macos" -maxdepth 1 -name '*.app' | head -1)"
[[ -d "$APP" ]] || die "no .app under $BUNDLE_DIR/macos"

say "Checking the app signature"
codesign --verify --deep --strict --verbose=2 "$APP"
codesign -dv "$APP" 2>&1 | grep -E 'Authority=Developer ID|TeamIdentifier|flags' || true

# --- 4. Notarize and staple ---------------------------------------------------
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

notarize() { # <file>
  local log="$WORK/notary-$(basename "$1").log" id
  say "Notarizing $(basename "$1") (usually 2 to 10 minutes)"
  xcrun notarytool submit "$1" "${NOTARY_ARGS[@]}" --wait --timeout 60m | tee "$log" || die "notarytool submit failed"
  if ! grep -q 'status: Accepted' "$log"; then
    id="$(sed -n 's/^ *id: \([0-9a-f-]\{36\}\).*/\1/p' "$log" | head -1)"
    [[ -n "$id" ]] && xcrun notarytool log "$id" "${NOTARY_ARGS[@]}" || true
    die "Apple did not accept $(basename "$1"); the log above names the file that failed"
  fi
}

# The app is notarized and stapled on its own first, so it opens cleanly even
# offline and even after someone copies it out of the DMG.
ditto -c -k --keepParent "$APP" "$WORK/app.zip"
notarize "$WORK/app.zip"
xcrun stapler staple "$APP"

# --- 5. DMG around the stapled app --------------------------------------------
VERSION="$(sed -n 's/.*"version": *"\([^"]*\)".*/\1/p' "$TAURI_DIR/tauri.conf.json" | head -1)"
ARCH="$(uname -m)"
mkdir -p "$OUT_DIR"
DMG="$OUT_DIR/veeria-$VERSION-macos-$ARCH.dmg"
say "Building $(basename "$DMG")"
mkdir "$WORK/dmg"
ditto "$APP" "$WORK/dmg/$(basename "$APP")"
ln -s /Applications "$WORK/dmg/Applications"
rm -f "$DMG"
hdiutil create -volname "veeria" -srcfolder "$WORK/dmg" -fs HFS+ -format UDZO -ov "$DMG" >/dev/null
codesign --force --timestamp --sign "$APPLE_SIGNING_IDENTITY" "$DMG"
notarize "$DMG"
xcrun stapler staple "$DMG"
xcrun stapler validate "$DMG"

# --- 6. Gatekeeper check -------------------------------------------------------
say "Asking Gatekeeper"
spctl --assess --type execute --verbose=2 "$APP"
spctl --assess --type open --context context:primary-signature --verbose=2 "$DMG"

# Checksum file names the DMG only, so `shasum -c` works after download and no local path leaks.
(cd "$(dirname "$DMG")" && shasum -a 256 "$(basename "$DMG")") | tee "$DMG.sha256"
say "Done: $DMG"

# --- 7. In-app update ------------------------------------------------------------
# The stapled app again, packed the way the updater reads it and signed with the update key.
UPDATE_KEY="${VEERIA_UPDATE_KEY:-$HOME/.tauri/veeria.key}"
if [[ -r "$UPDATE_KEY" ]]; then
  case "$ARCH" in arm64) SYSTEM=macos-aarch64 ;; *) SYSTEM=macos-x86_64 ;; esac
  TARBALL="$OUT_DIR/veeria-$VERSION-macos-$ARCH.app.tar.gz"
  # No ._ files: they would break the app's signature after the update.
  COPYFILE_DISABLE=1 tar -czf "$TARBALL" -C "$(dirname "$APP")" "$(basename "$APP")"
  TAURI_SIGNING_PRIVATE_KEY="$(cat "$UPDATE_KEY")" \
    node "$ROOT/scripts/update-manifest.mjs" "${RELEASE_TAG:-v$VERSION}" "$SYSTEM" "app=$TARBALL"
  say "Upload these too, so veeria can update itself: $(basename "$TARBALL"), update-$SYSTEM.json"
else
  warn "no update key at $UPDATE_KEY: veeria can't install this version by itself (see docs/release-mac.md)"
fi
