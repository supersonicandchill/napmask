#!/usr/bin/env bash
# NapMask release preflight. Run from the project folder on the Mac.
#
#   bash release-check.sh              install, test, build, sync, then check everything
#   bash release-check.sh --checks     only the checks (changes nothing, touches no network)
#   bash release-check.sh --archive    everything above, then build a Release archive
#                                      from the command line (needs your Team set in Xcode)
#
# Every line prints PASS or FAIL. Nothing is reported as fine unless it was actually checked.
set -uo pipefail
cd "$(dirname "$0")"

MODE="full"
case "${1:-}" in
  --checks) MODE="checks" ;;
  --archive) MODE="archive" ;;
  "") ;;
  *) echo "Unknown option: $1"; echo "Use --checks or --archive, or no option."; exit 2 ;;
esac

PASS=0; FAIL=0; TESTS_OK=-1
ok()   { PASS=$((PASS+1)); printf '  PASS  %s\n' "$1"; }
bad()  { FAIL=$((FAIL+1)); printf '  FAIL  %s\n' "$1"; [ -n "${2:-}" ] && printf '        -> %s\n' "$2"; }
check(){ if eval "$2" >/dev/null 2>&1; then ok "$1"; else bad "$1" "${3:-}"; fi; }
step() { printf '\n==> %s\n' "$1"; }

ID="com.grumpypotato.napmask"
IOS="ios/App"
PLIST="$IOS/App/Info.plist"
PBX="$IOS/App.xcodeproj/project.pbxproj"

if [ "$MODE" != "checks" ]; then
  [ -f package.json ] && [ -d src ] || { echo "Run this from the napmask project folder."; exit 2; }
  command -v node >/dev/null || { echo "node is missing. Install it from https://nodejs.org"; exit 2; }
  command -v pod  >/dev/null || { echo "CocoaPods is missing. Run: brew install cocoapods"; exit 2; }

  step "npm install (fetches every package the app needs)"
  npm install || { echo "npm install failed. Stopping."; exit 1; }

  step "npm test (every test; they passed on the build machine, this confirms they pass on your Mac too)"
  if npm test; then TESTS_OK=1; else TESTS_OK=0; echo "Tests failed on this Mac. Continuing so the rest can run, but this counts as a FAIL below."; fi

  step "npm run build (the production web build that goes into the app)"
  npm run build || { echo "Build failed. Stopping."; exit 1; }

  step "npx cap sync ios (copies the web build into Xcode and registers the native plugins)"
  npx cap sync ios || { echo "cap sync failed. Stopping."; exit 1; }
fi

step "Checks"
if [ "$TESTS_OK" = "1" ]; then ok "All tests passed on this Mac"; elif [ "$TESTS_OK" = "0" ]; then bad "Tests failed on this Mac" "Scroll up for the first FAIL line and send it to me"; fi
check "Project is the NapMask web app"            '[ -f src/main.js ] && [ -f package.json ]'
check "Bundle ID in capacitor.config.json is $ID"  "grep -q '\"appId\": *\"$ID\"' capacitor.config.json" "Edit capacitor.config.json appId, then run: npx cap sync ios"
check "Xcode project exists (ios/App)"             "[ -d $IOS/App.xcodeproj ]" "Run: npx cap add ios"
check "Xcode bundle ID is $ID"                     "grep -q 'PRODUCT_BUNDLE_IDENTIFIER = $ID;' $PBX"
check "A development Team is set in the Xcode project" "grep -Eq 'DEVELOPMENT_TEAM = [A-Z0-9]{10};' $PBX" "In Xcode: App target > Signing & Capabilities > pick your Team"
check "Version and build number are set"           "grep -q 'MARKETING_VERSION' $PBX && grep -q 'CURRENT_PROJECT_VERSION' $PBX"
printf '        version %s, build %s\n' "$(grep -m1 MARKETING_VERSION "$PBX" 2>/dev/null | tr -dc '0-9.')" "$(grep -m1 CURRENT_PROJECT_VERSION "$PBX" 2>/dev/null | tr -dc '0-9')"

check "Microphone message is in Info.plist"        "grep -q NSMicrophoneUsageDescription $PLIST" "Run: bash setup-ios.sh $ID"
check "Background audio mode is in Info.plist"     "grep -q '<string>audio</string>' $PLIST" "Run: bash setup-ios.sh $ID"

check "npm packages are installed (node_modules)"  "[ -d node_modules/cordova-plugin-purchase ] && [ -d node_modules/capacitor-native-settings ] && [ -d node_modules/@capacitor/ios ]" "Run: npm install"
check "Purchase plugin is registered natively"     "grep -q 'cordova-plugin-purchase' $IOS/App/config.xml || grep -rq 'cordova-plugin-purchase' $IOS/capacitor-cordova-ios-plugins 2>/dev/null || grep -q 'cordova-plugin-purchase' $IOS/App/public/cordova_plugins.js" "Run: npx cap sync ios"
check "Open Settings plugin is in the Podfile"     "grep -q 'CapacitorNativeSettings' $IOS/Podfile" "Run: npx cap sync ios"
check "Pods are installed"                         "[ -d $IOS/Pods ] && [ -f $IOS/Podfile.lock ]" "Run: npx cap sync ios"

check "Xcode copy of the web app has the new button label" "grep -rq 'Measure your space' $IOS/App/public/assets" "Run: npm run build, then npx cap sync ios"
check "Xcode copy has no old 'Listen to the noise' label"  "[ -d $IOS/App/public/assets ] && ! grep -rq 'Listen to the noise' $IOS/App/public/assets" "Run: npm run build, then npx cap sync ios"
check "Xcode copy knows the product ID"            "grep -rq 'com.grumpypotato.napmask.unlock' $IOS/App/public/assets" "Run: npm run build, then npx cap sync ios"

ICON="$IOS/App/Assets.xcassets/AppIcon.appiconset/AppIcon-512@2x.png"
icon_ok() {
  python3 - "$ICON" <<'PY'
import struct, sys
d = open(sys.argv[1], 'rb').read(33)
assert d[:8] == b'\x89PNG\r\n\x1a\n', 'not a PNG'
w, h = struct.unpack('>II', d[16:24])
assert (w, h) == (1024, 1024), f'size {w}x{h}'
assert d[25] not in (4, 6), 'has an alpha channel'
PY
}
check "App icon is a 1024x1024 PNG with no alpha"  "icon_ok" "Run: python3 resources/install-icon.py"
sum8() { { shasum -a 256 "$1" 2>/dev/null || sha256sum "$1" 2>/dev/null; } | cut -c1-8; }
SRC_SUM=$(sum8 resources/icon-1024.png)
DST_SUM=$(sum8 "$ICON")
check "Installed icon is the raccoon icon from resources/" "[ -n '$SRC_SUM' ] && [ '$SRC_SUM' = '$DST_SUM' ]" "Run: python3 resources/install-icon.py"

printf '\n%s passed, %s failed.\n' "$PASS" "$FAIL"

if [ "$MODE" = "archive" ]; then
  if [ "$FAIL" -ne 0 ]; then echo "Not archiving: fix the FAIL lines first."; exit 1; fi
  step "Building a Release archive (several minutes; automatic signing uses the Team you set in Xcode)"
  DAY="$(date +%Y-%m-%d)"
  OUT="$HOME/Library/Developer/Xcode/Archives/$DAY"
  mkdir -p "$OUT"
  ARCH="$OUT/NapMask $(date +%H.%M).xcarchive"
  ( cd "$IOS" && xcodebuild -workspace App.xcworkspace -scheme App -configuration Release \
      -destination 'generic/platform=iOS' -archivePath "$ARCH" -allowProvisioningUpdates archive 2>&1 \
      | grep -E 'error:|warning: .*(signing|provisioning)|ARCHIVE|BUILD' )
  if [ -d "$ARCH" ]; then
    echo; echo "ARCHIVE SUCCEEDED: $ARCH"
    echo "Open Xcode > Window > Organizer > Archives, pick it, then Distribute App."
  else
    echo; echo "ARCHIVE FAILED. Copy everything above and send it to me."; exit 1
  fi
fi

[ "$FAIL" -eq 0 ] && exit 0 || exit 1
