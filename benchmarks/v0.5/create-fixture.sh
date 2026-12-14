#!/bin/bash
set -euo pipefail

if [ "$#" -gt 1 ]; then
  printf '%s\n' 'Usage: create-fixture.sh [new-directory]' >&2
  exit 64
fi
if [ "$#" -eq 1 ]; then
  smsai_fixture=$1
  mkdir -- "$smsai_fixture"
else
  smsai_fixture=$(mktemp -d)
fi
mkdir -p "$smsai_fixture"/{frontend,backend,test}

cat > "$smsai_fixture/frontend/index.html" <<'EOF'
<!doctype html>
<html lang="en">
<meta charset="utf-8">
<title>Room reservation</title>
<link rel="stylesheet" href="styles.css">
<main>
  <h1>Rooms</h1>
  <div class="actions"><button type="button">Find a room</button></div>
</main>
EOF

cat > "$smsai_fixture/frontend/styles.css" <<'EOF'
.actions {
  display: flex;
  justify-content: flex-start;
}
EOF

cat > "$smsai_fixture/backend/schema.sql" <<'EOF'
CREATE TABLE room (id INTEGER PRIMARY KEY, name TEXT NOT NULL);
INSERT INTO room (id, name) VALUES (1, 'Grove'), (2, 'Larch');
EOF

cat > "$smsai_fixture/backend/rooms.mjs" <<'EOF'
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

export function openRooms() {
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync(new URL('./schema.sql', import.meta.url), 'utf8'));
  return db;
}

export function handle(db, method, pathname) {
  if (method === 'GET' && pathname === '/api/rooms') {
    return { status: 200, body: db.prepare('SELECT id, name FROM room ORDER BY id').all() };
  }
  return { status: 404, body: { error: 'Not found' } };
}
EOF

cat > "$smsai_fixture/test/rooms.test.mjs" <<'EOF'
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { handle, openRooms } from '../backend/rooms.mjs';

test('lists both rooms', () => {
  const db = openRooms();
  try {
    const result = handle(db, 'GET', '/api/rooms');
    assert.equal(result.status, 200);
    assert.deepEqual(result.body.map((room) => room.name), ['Grove', 'Larch']);
  } finally {
    db.close();
  }
});
EOF

git -C "$smsai_fixture" init -q
git -C "$smsai_fixture" add frontend backend test
git -C "$smsai_fixture" -c user.name='smsai fixture' -c user.email='fixture@example.invalid' \
  -c commit.gpgsign=false -c core.hooksPath=/dev/null commit -qm 'Delivery benchmark fixture'
git -C "$smsai_fixture" rev-parse HEAD
printf 'Fixture: %s\n' "$smsai_fixture"
