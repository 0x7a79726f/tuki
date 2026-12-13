import assert from 'node:assert/strict';
import { DatabaseSync, sql } from 'node:sqlite';

const db = new DatabaseSync(import.meta.dirname + '/test.db');

db.exec(`
    PRAGMA journal_mode = WAL;

    CREATE TABLE IF NOT EXISTS users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL UNIQUE,
        age INTEGER
    );
`);

console.log('[PASS] Database opened');

// Insert without duplicating records across runs
db.exec(sql`
    INSERT OR IGNORE INTO users (name, age)
    VALUES (${'Twilight'}, ${22})
`);

db.exec(sql`
    INSERT OR IGNORE INTO users (name, age)
    VALUES (${'Alice'}, ${24})
`);

console.table(db.prepare('SELECT * FROM users').all());

db.close();

console.log('[PASS] Database closed');

// Reopen and verify persistence
const reopened = new DatabaseSync(import.meta.dirname + '/test.db');

const user = reopened.prepare(sql`SELECT * FROM users WHERE name = ${'Twilight'}`).get();

assert.equal(user.name, 'Twilight');
assert.equal(user.age, 22);

console.log('[PASS] File persistence');

console.log('Journal mode:', reopened.prepare('PRAGMA journal_mode').get().journal_mode);

reopened.close();

console.log('All tests passed!');
