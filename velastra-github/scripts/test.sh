#!/bin/sh
# Runs every contract test file at the same time (five processes), then reports. Fails if any file fails.
cd "$(dirname "$0")/.." && npx hardhat compile --quiet && d=$(mktemp -d) && for f in test/*.test.js; do ( npx hardhat test --no-compile "$f" > "$d/$(basename "$f").txt" 2>&1; echo $? > "$d/$(basename "$f").code" ) & done; wait
cat "$d"/*.txt; grep -hE '^0$' "$d"/*.code | wc -l | xargs echo "files passed:"; ! grep -qvE '^0$' "$d"/*.code
