#!/bin/bash
# Creates a self-signed "Voxa Local Signing" code-signing identity in its own keychain,
# outside the repo. Signing every build with the same identity keeps macOS permissions
# (Accessibility, Input Monitoring, Microphone, Speech) granted across rebuilds.
# It does not satisfy Gatekeeper on other Macs; that needs an Apple Developer ID.
set -euo pipefail

DIR="$HOME/.voxa-signing"
KEYCHAIN="$DIR/voxa-signing.keychain-db"
NAME="Voxa Local Signing"

if [ -f "$KEYCHAIN" ]; then
  echo "Signing keychain already exists at $KEYCHAIN"
  exit 0
fi

mkdir -p "$DIR"
chmod 700 "$DIR"
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT

PASS=$(/usr/bin/openssl rand -hex 16)
printf '%s' "$PASS" >"$DIR/keychain-password"
chmod 600 "$DIR/keychain-password"

cat >"$TMP/cert.cnf" <<EOF
[req]
distinguished_name = dn
x509_extensions = ext
prompt = no
[dn]
CN = $NAME
[ext]
basicConstraints = critical, CA:false
keyUsage = critical, digitalSignature
extendedKeyUsage = critical, codeSigning
subjectKeyIdentifier = hash
EOF

/usr/bin/openssl req -x509 -newkey rsa:2048 -nodes -days 3650 -sha256 \
  -config "$TMP/cert.cnf" -keyout "$TMP/key.pem" -out "$TMP/cert.pem" 2>/dev/null
/usr/bin/openssl pkcs12 -export -inkey "$TMP/key.pem" -in "$TMP/cert.pem" \
  -name "$NAME" -passout "pass:$PASS" -out "$TMP/identity.p12"

security create-keychain -p "$PASS" "$KEYCHAIN"
security set-keychain-settings "$KEYCHAIN"
security unlock-keychain -p "$PASS" "$KEYCHAIN"
security import "$TMP/identity.p12" -k "$KEYCHAIN" -P "$PASS" -T /usr/bin/codesign >/dev/null
security set-key-partition-list -S apple-tool:,apple: -s -k "$PASS" "$KEYCHAIN" >/dev/null
cp "$TMP/cert.pem" "$DIR/voxa-signing.pem"

echo "Created \"$NAME\" in $KEYCHAIN"
