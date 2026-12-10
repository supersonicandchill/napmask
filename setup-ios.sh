#!/usr/bin/env bash
# NapMask: from the unzipped project to an Xcode project that is ready to run on a phone.
# Usage (from the project folder):  bash setup-ios.sh com.yourname.napmask
set -euo pipefail
cd "$(dirname "$0")"

BUNDLE_ID="${1:-}"
if [ -z "$BUNDLE_ID" ]; then
  echo "Usage: bash setup-ios.sh com.yourname.napmask"
  exit 1
fi
case "$BUNDLE_ID" in
  *[!A-Za-z0-9.-]*) echo "The bundle ID may only contain letters, numbers, dots and hyphens."; exit 1 ;;
esac

step() { printf '\n==> %s\n' "$1"; }

step "Checking tools"
command -v node >/dev/null || { echo "node is not installed. Install it from https://nodejs.org, then run this again."; exit 1; }
command -v npm  >/dev/null || { echo "npm is not installed. It comes with Node."; exit 1; }
command -v python3 >/dev/null || { echo "python3 is not installed. On a Mac, run: xcode-select --install"; exit 1; }
echo "node $(node -v), npm $(npm -v)"
if [ "$(uname)" = "Darwin" ]; then
  xcodebuild -version >/dev/null 2>&1 || { echo "Xcode is not set up. Install Xcode, open it once, then run: sudo xcode-select -s /Applications/Xcode.app"; exit 1; }
  command -v pod >/dev/null || { echo "CocoaPods is missing. Run: brew install cocoapods"; exit 1; }
  echo "$(xcodebuild -version | head -1), CocoaPods $(pod --version)"
fi

step "Installing packages (npm install)"
npm install

step "Building the web app (npm run build)"
npm run build

step "Setting the bundle ID to $BUNDLE_ID"
node -e 'const fs=require("fs"),f="capacitor.config.json",c=JSON.parse(fs.readFileSync(f,"utf8"));c.appId=process.argv[1];fs.writeFileSync(f,JSON.stringify(c,null,2)+"\n")' "$BUNDLE_ID"

if [ -d ios ]; then
  echo "ios/ already exists, so the Xcode project is not regenerated."
  echo "If you changed the bundle ID, set it in Xcode (App target > Signing & Capabilities) or delete ios/ and run this again."
else
  step "Creating the Xcode project (npx cap add ios)"
  npx cap add ios
fi

step "Installing the app icon (resources/icon-1024.png)"
python3 resources/install-icon.py

step "Adding the microphone message and background audio to Info.plist"
python3 - <<'PY'
import plistlib
path = "ios/App/App/Info.plist"
with open(path, "rb") as f:
    plist = plistlib.load(f)
plist["NSMicrophoneUsageDescription"] = (
    "NapMask listens once to the noise you want to cover and builds a mask from its "
    "frequency shape. The audio is analyzed on your phone and is not saved or sent anywhere."
)
modes = plist.setdefault("UIBackgroundModes", [])
if "audio" not in modes:
    modes.append("audio")
with open(path, "wb") as f:
    plistlib.dump(plist, f)
print("Info.plist updated")
PY

step "Copying the build into the Xcode project (npx cap sync ios)"
npx cap sync ios

printf '\nDone. Next:\n  npx cap open ios\nThen in Xcode: App target > Signing & Capabilities > pick your Team, choose your iPhone at the top, press Cmd+R.\n'
