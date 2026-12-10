"""Install resources/icon-1024.png as the iOS app icon.

Run from the project root after `npx cap add ios`. Checks the things the App
Store rejects (wrong size, alpha channel) before copying.
"""
import json
import os
import shutil
import struct
import sys

SRC = "resources/icon-1024.png"
DST_DIR = "ios/App/App/Assets.xcassets/AppIcon.appiconset"

if not os.path.isfile(SRC):
    sys.exit("resources/icon-1024.png is missing")
with open(SRC, "rb") as f:
    head = f.read(33)
if head[:8] != b"\x89PNG\r\n\x1a\n":
    sys.exit("icon is not a PNG")
w, h = struct.unpack(">II", head[16:24])
if (w, h) != (1024, 1024):
    sys.exit("icon must be 1024x1024, found %dx%d" % (w, h))
if head[25] in (4, 6):  # PNG color types that carry an alpha channel
    sys.exit("icon has an alpha channel; the App Store rejects that")

os.makedirs(DST_DIR, exist_ok=True)
shutil.copyfile(SRC, os.path.join(DST_DIR, "AppIcon-512@2x.png"))
contents = {
    "images": [
        {"filename": "AppIcon-512@2x.png", "idiom": "universal", "platform": "ios", "size": "1024x1024"}
    ],
    "info": {"author": "xcode", "version": 1},
}
with open(os.path.join(DST_DIR, "Contents.json"), "w") as f:
    json.dump(contents, f, indent=2)
    f.write("\n")
print("App icon installed")
