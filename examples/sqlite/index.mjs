import assert from 'node:assert/strict';
import { DatabaseSync, sql } from 'node:sqlite';

const db = new DatabaseSync(':memory:');

db.exec(`
    CREATE TABLE users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        age INTEGER,
        avatar BLOB
    )
`);

console.log('[PASS] Database initialized');

// Prepared statements
const insert = db.prepare('INSERT INTO users (name, age) VALUES (?, ?)');

insert.run('Twilight', 22);
insert.run('Alice', 24);

console.log('[PASS] Prepared statements');

// Named parameters
db.prepare('INSERT INTO users (name, age) VALUES ($name, $age)').run({ name: 'Bob', age: 25 });

console.log('[PASS] Named parameters');

// Tagged template
const name = 'Charlie';
const age = 23;

db.exec(sql`
    INSERT INTO users (name, age)
    VALUES (${name}, ${age})
`);

const user = db.prepare(sql`SELECT * FROM users WHERE name = ${name}`).get();

assert.equal(user.age, 23);

console.log('[PASS] SQL tagged template');

// SQL injection prevention
const malicious = "'; DROP TABLE users; --";

db.exec(sql`
    INSERT INTO users (name, age)
    VALUES (${malicious}, ${20})
`);

assert.equal(db.prepare('SELECT COUNT(*) AS count FROM users').get().count, 5);

console.log('[PASS] SQL injection prevention');

// Query all
const users = db.prepare('SELECT * FROM users').all();

console.table(users);

console.log('[PASS] Query all');

// Transactions
db.exec('BEGIN');

insert.run('Temporary', 30);

db.exec('ROLLBACK');

assert.equal(db.prepare('SELECT COUNT(*) AS count FROM users').get().count, 5);

console.log('[PASS] Transactions');

// Binary data
const avatar = new Uint8Array([0, 127, 128, 255]);

db.prepare('UPDATE users SET avatar = ? WHERE id = ?').run(avatar, 1);

const binary = db.prepare('SELECT avatar FROM users WHERE id = 1').get().avatar;

assert.deepEqual(binary, avatar);

console.log('[PASS] BLOB support');

// BigInt
const bigint = db.prepare('SELECT 9223372036854775807 AS value');

bigint.setReadBigInts(true);

assert.equal(bigint.get().value, 9223372036854775807n);

console.log('[PASS] BigInt support');

// Lazy iteration
let count = 0;

for (const user of db.prepare('SELECT * FROM users').iterate()) {
    count++;
}

assert.equal(count, 5);

console.log('[PASS] Lazy iteration');

// Array results
const statement = db.prepare('SELECT name, age FROM users');

statement.setReturnArrays(true);

console.log('Arrays:', statement.all());
console.log('[PASS] Array results');

// Metadata
console.log('Columns:', statement.columns());
console.log('Source SQL:', statement.sourceSQL);
console.log('Expanded SQL:', insert.expandedSQL);

console.log('[PASS] Statement metadata');

// SQLite version
console.log('SQLite version:', db.prepare('SELECT sqlite_version() AS version').get().version);

// Lifecycle
db.close();

assert.equal(db.isOpen, false);

console.log('[PASS] Database closed');
console.log('\nAll SQLite tests passed!');
