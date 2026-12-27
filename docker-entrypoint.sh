#!/bin/sh
set -e

if [ "$RUN_MIGRATIONS" != "false" ]; then
  echo "Running database migrations..."
  ./node_modules/.bin/prisma migrate deploy
fi

exec "$@"