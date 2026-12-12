#!/bin/sh
# Copies the hooks in githooks/ into this clone. Run it yourself, once per clone.
# A hook that is already Verity's own (it runs one of Verity's tools) is updated.
# Any other existing hook with different content is left alone.
set -eu

root=$(git rev-parse --show-toplevel)
dest=$(git rev-parse --git-path hooks)
cd "$root"
mkdir -p "$dest"

status=0
for hook in githooks/*; do
  target="$dest/$(basename "$hook")"
  if [ -e "$target" ] && ! cmp -s "$hook" "$target"; then
    if grep -qE 'tools/(sweep|check-dco|hook-tests|add-signoff|session)\.mjs' "$target"; then
      echo "Updated: $target (was an older Verity hook)"
    else
      echo "Skipped: $target already exists and differs. Merge it by hand." >&2
      status=1
      continue
    fi
  fi
  cp "$hook" "$target"
  chmod +x "$target"
  echo "Installed: $target"
done
echo "The secret scan and tests are off by default. To enable them, set in .env:"
echo "  SWEEP_ON_COMMIT=true   scan staged files and commit messages"
echo "  SWEEP_ON_PUSH=true     scan every commit being pushed"
echo "  LOCAL_TESTING_ON_COMMIT=true   run the tests on git commit"
echo "  LOCAL_TESTING_ON_PUSH=true     run the tests on git push"
echo "  AUTO_SIGNOFF=true              add the DCO sign-off for you (GitHub Desktop)"
exit $status
