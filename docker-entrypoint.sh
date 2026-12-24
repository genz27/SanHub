#!/bin/sh
set -e

# Auto-generate NEXTAUTH_SECRET if not provided
if [ -z "$NEXTAUTH_SECRET" ]; then
  # Generate a random 32-byte hex string
  export NEXTAUTH_SECRET=$(head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n')
  echo "[SanHub] Auto-generated NEXTAUTH_SECRET"
fi

# Auto-detect NEXTAUTH_URL if not provided
if [ -z "$NEXTAUTH_URL" ]; then
  export NEXTAUTH_URL="http://localhost:3000"
  echo "[SanHub] Using default NEXTAUTH_URL: $NEXTAUTH_URL"
fi

# PostgreSQL only seeds an administrator when both credentials were supplied.
# Existing installations always use the password hash stored in the database.

echo "[SanHub] Starting server..."
exec "$@"
