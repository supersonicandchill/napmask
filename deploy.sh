#!/usr/bin/env bash
# One command: build NapMask and publish it to GitHub Pages.
#
#   bash deploy.sh
#
# What it does, in order (it stops at the first problem and says what to fix):
#   1. checks the tools it needs (git, node, npm, gh) and that gh is signed in to GitHub
#   2. installs packages, runs the tests, builds the web app into dist/
#   3. creates the GitHub repo "napmask" under your account if it does not exist yet
#   4. pushes the source code to the main branch
#   5. publishes dist/ (plus the privacy page) to the gh-pages branch and turns on GitHub Pages
#   6. waits for the site to answer and prints the address
#
# Safe to run again: every run republishes. Set SKIP_TESTS=1 to skip the tests.
# The web build is free and unlocked. The App Store build (inside Xcode) is the one that sells the unlock.
set -euo pipefail
cd "$(dirname "$0")"

REPO="${REPO:-napmask}"
say()  { printf '\n==> %s\n' "$1"; }
die()  { printf '\nSTOPPED: %s\n' "$1" >&2; exit 1; }

say "1/6 Checking tools"
for t in git node npm gh; do command -v "$t" >/dev/null || die "$t is not installed. $( [ "$t" = gh ] && echo 'Run: brew install gh' || echo 'Install it, then run this again.')"; done
gh auth status >/dev/null 2>&1 || die "GitHub CLI is not signed in. Run: gh auth login   (choose GitHub.com, HTTPS, log in with the browser), then run this again."
gh auth setup-git >/dev/null 2>&1 || true   # lets plain git push use the gh login
OWNER="$(gh api user -q .login)"
[ -n "$OWNER" ] || die "Could not read your GitHub username from gh."
echo "Signed in to GitHub as $OWNER; repo will be $OWNER/$REPO"

say "2/6 Install, test, build"
npm install
if [ "${SKIP_TESTS:-0}" != "1" ]; then npm test; else echo "(tests skipped)"; fi
npm run build
[ -f dist/index.html ] || die "The build did not produce dist/index.html."

say "3/6 Repo on GitHub"
if gh repo view "$OWNER/$REPO" >/dev/null 2>&1; then
  echo "$OWNER/$REPO already exists."
else
  # GitHub Pages is free only for public repos on a free account.
  gh repo create "$OWNER/$REPO" --public --description "NapMask: noise masks for nap time" >/dev/null
  echo "Created $OWNER/$REPO."
fi
URL="https://github.com/$OWNER/$REPO.git"

say "4/6 Push the source (main branch)"
[ -d .git ] || git init -q
# Keep generated and huge things out of the repo.
for line in node_modules dist .DS_Store ios/App/Pods ios/App/build _stale _update.zip _dist.zip; do
  grep -qxF "$line" .gitignore 2>/dev/null || echo "$line" >> .gitignore
done
git checkout -q -B main
git add -A
git -c user.name="${GIT_AUTHOR_NAME:-$OWNER}" -c user.email="${GIT_AUTHOR_EMAIL:-$OWNER@users.noreply.github.com}" commit -q -m "NapMask: deploy $(date +%Y-%m-%d)" || echo "(no source changes to commit)"
git push -q -f "$URL" main

say "5/6 Publish the web build (gh-pages branch) and turn on Pages"
SITE="$(mktemp -d)"
cp -R dist/. "$SITE/"
[ -f store/privacy-and-support.html ] && cp store/privacy-and-support.html "$SITE/privacy.html"
touch "$SITE/.nojekyll"
(
  cd "$SITE"
  git init -q
  git checkout -q -b gh-pages
  git add -A
  git -c user.name="${GIT_AUTHOR_NAME:-$OWNER}" -c user.email="${GIT_AUTHOR_EMAIL:-$OWNER@users.noreply.github.com}" commit -q -m "Deploy NapMask web build"
  git push -q -f "$URL" gh-pages
)
rm -rf "$SITE"
gh api -X POST "repos/$OWNER/$REPO/pages" -f "source[branch]=gh-pages" -f "source[path]=/" >/dev/null 2>&1 \
  || gh api -X PUT "repos/$OWNER/$REPO/pages" -f "source[branch]=gh-pages" -f "source[path]=/" >/dev/null 2>&1 \
  || echo "(Pages was already on, or GitHub refused the change. If the site does not appear, open https://github.com/$OWNER/$REPO/settings/pages and set Source = Deploy from a branch, gh-pages, / (root).)"

say "6/6 Waiting for the site"
SITEURL="https://$OWNER.github.io/$REPO/"
for i in $(seq 1 18); do
  code="$(curl -s -o /dev/null -w '%{http_code}' "$SITEURL" || true)"
  [ "$code" = "200" ] && { printf '\nLIVE: %s\nPrivacy page: %sprivacy.html\n' "$SITEURL" "$SITEURL"; exit 0; }
  sleep 10
done
printf '\nPublished, but GitHub has not answered yet (first deploys can take a few minutes).\nTry again shortly: %s\n' "$SITEURL"
