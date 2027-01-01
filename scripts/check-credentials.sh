#!/usr/bin/env bash
# Run against the Git index before committing or in a clean CI checkout.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"

# Check force-added local configuration and binary signing files before scanning text.
files=$(git ls-files --cached -- '.env' '*/.env' '*.env' '.env.*' '*/.env.*' \
  ':(exclude,glob)**/.env.example' ':(exclude,glob)**/.env.*.example' \
  ':(exclude,glob)**/.env.sample' ':(exclude,glob)**/.env.template' \
  '*.p8' '*.p12' '*.pfx' '*.jks' '*.keystore' \
  'scripts/local-release' 'certs' 'SIGNING-INFO.md' '.build' 'artifacts' \
  '*.ipa' '*.pkg' '*.aab' '*.apk' '*.xcarchive/*' '*.xcarchive.zip' \
  '*.dSYM/*' '*.dSYM.zip' '*.dSYMs.zip' '*.xcresult/*' '*.xcdistributionlogs/*' \
  'ExportOptions.plist' '*/ExportOptions.plist' 'DistributionSummary.plist' '*/DistributionSummary.plist' \
  '*.mobileprovision' '*.provisionprofile' '*.keychain-db' 'key.properties' '*/key.properties' \
  'keystore.properties' '*/keystore.properties')
if [[ -n "$files" ]]; then
  echo "Remove local configuration, signing files or store artifacts from the Git index:" >&2
  printf '%s\n' "$files" >&2
  exit 1
fi

# Report paths only. Match actual PEM lines, not parser strings in source code.
if git grep --cached -IlE \
  -e '^[[:space:]]*-----BEGIN ([A-Z0-9]+ )*PRIVATE KEY-----' \
  -e '"private_key"[[:space:]]*:[[:space:]]*"-----BEGIN (RSA )?PRIVATE KEY-----' \
  -e '"type"[[:space:]]*:[[:space:]]*"service_account"' \
  -e 'GOCSPX-[A-Za-z0-9_-]{24,}' \
  -e '^(untrusted comment: )?(minisign |rsign )?encrypted secret key' --; then
  echo "Remove credentials from the Git index. Rotate any exposed credentials." >&2
  exit 1
else
  status=$?
  [[ $status == 1 ]] || exit "$status"
fi
