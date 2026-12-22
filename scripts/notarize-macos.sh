#!/usr/bin/env bash
set -euo pipefail

out=$1
version=$2
dmg="$out/Wiredeck-$version-macos-arm64.dmg"
archive="$out/Wiredeck-$version-macos-aarch64.tar.gz"
requirement="=anchor apple generic and certificate leaf[subject.OU] = \"$APPLE_TEAM_ID\""
codesign --verify --strict --test-requirement "$requirement" "$dmg"

# Development builds ship only the DMG. Stable releases also update the app in place.
if [[ "$version" != *-dev.* ]]; then
  dir=$(mktemp -d)
  trap 'rm -rf "$dir"' EXIT
  tar -xzf "$archive" -C "$dir"
  app="$dir/Wiredeck.app"
  codesign --verify --deep --strict --test-requirement "$requirement" "$app"
fi

auth=(--apple-id "$APPLE_ID" --password "$APPLE_PASSWORD" --team-id "$APPLE_TEAM_ID")
submission=$(xcrun notarytool submit "$dmg" --output-format json "${auth[@]}")
id=$(python3 -c 'import json, sys; print(json.load(sys.stdin)["id"])' <<< "$submission")
echo "Apple notarization submission $id"
for attempt in 1 2 3; do
  if result=$(xcrun notarytool wait "$id" --output-format json "${auth[@]}"); then
    break
  fi
  if [[ "$attempt" == 3 ]]; then
    echo "::error::Could not retrieve notarization status for $id."
    exit 1
  fi
  echo "::warning::Retrying status lookup for $id in 30s."
  sleep 30
done
status=$(python3 -c 'import json, sys; print(json.load(sys.stdin)["status"])' <<< "$result")
if [[ "$status" != Accepted ]]; then
  echo "::error::Apple notarization $id returned $status."
  xcrun notarytool log "$id" "${auth[@]}"
  exit 1
fi

# Apple issues tickets for the disk image and the app it contains.
xcrun stapler staple "$dmg"
xcrun stapler validate "$dmg"
if [[ "$version" != *-dev.* ]]; then
  xcrun stapler staple "$app"
  xcrun stapler validate "$app"
  codesign --verify --deep --strict --test-requirement "$requirement" "$app"
  COPYFILE_DISABLE=1 tar -czf "$archive" -C "$dir" Wiredeck.app
fi
