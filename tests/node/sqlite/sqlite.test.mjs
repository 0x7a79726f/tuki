import { test, assertStrictEquals as equal } from '../../harness/mod.mjs';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createRequire } from 'node:module';

test('node:sqlite is available to CommonJS', () => {
    equal(createRequire(import.meta.url)('node:sqlite').DatabaseSync, DatabaseSync);
});

test('prepared statements bind named and positional parameters and return null-prototype rows', () => {
    const db = new DatabaseSync(':memory:');
    try {
        db.exec('CREATE TABLE items (id INTEGER PRIMARY KEY, name TEXT NOT NULL, payload BLOB)');
        const insert = db.prepare('INSERT INTO items(name, payload) VALUES ($name, ?)');
        equal(insert.run({ name: 'hello' }, new Uint8Array([1, 2, 3])).changes, 1);
        equal(insert.run({ $name: 'world' }, new Uint8Array()).lastInsertRowid, 2);
        const select = db.prepare('SELECT * FROM items ORDER BY id');
        const rows = select.all();
        equal(rows.length, 2);
        equal(Object.getPrototypeOf(rows[0]), null);
        equal(rows[0].name, 'hello');
        assert.deepEqual(Array.from(rows[0].payload), [1, 2, 3]);
        equal(rows[1].payload.byteLength, 0);
        equal(db.prepare('SELECT name FROM items WHERE id = ?').get(99), undefined);
        equal(select.columns()[0].name, 'id');
    } finally { db.close(); }
});

test('large integers, arrays and iterator cleanup', () => {
    const db = new DatabaseSync(':memory:');
    try {
        const large = db.prepare('SELECT 9223372036854775807 AS n');
        assert.throws(() => large.get(), { code: 'ERR_OUT_OF_RANGE' });
        large.setReadBigInts(true);
        equal(large.get().n, 9223372036854775807n);
        const stmt = db.prepare('SELECT 1 AS n UNION ALL SELECT 2');
        stmt.setReturnArrays(true);
        const iterator = stmt.iterate();
        equal(iterator.next().value[0], 1);
        iterator.return();
        assert.deepEqual(stmt.all(), [[1], [2]]);
    } finally { db.close(); }
});

test('transactions and deferred opening', () => {
    const db = new DatabaseSync(':memory:', { open: false });
    equal(db.isOpen, false);
    db.open();
    equal(db.isOpen, true);
    db.exec('CREATE TABLE t (n INTEGER); BEGIN; INSERT INTO t VALUES (1)');
    equal(db.isTransaction, true);
    db.exec('ROLLBACK');
    equal(db.isTransaction, false);
    equal(db.prepare('SELECT count(*) AS n FROM t').get().n, 0);
    const stmt = db.prepare('SELECT 1');
    db.close();
    equal(db.isOpen, false);
    assert.throws(() => stmt.get());
});

test('sql tag binds data without interpolating SQL text', async () => {
    const { sql } = await import('node:sqlite');
    // The tag is a Tuki extension, not present in Node.js.
    if (typeof sql !== 'function') return;
    const db = new DatabaseSync(':memory:');
    try {
        db.exec('CREATE TABLE users (name TEXT)');
        const name = "Robert'); DROP TABLE users; --";
        const query = sql`INSERT INTO users VALUES (${name})`;
        equal(query.text, 'INSERT INTO users VALUES (?)');
        equal(query.values[0], name);
        equal(Object.isFrozen(query), true);
        db.exec(query);
        const result = db.prepare(sql`SELECT name FROM users WHERE name = ${name}`).get();
        equal(result.name, name);
        assert.throws(() => db.prepare(sql`SELECT ${1}; SELECT 2`));
        assert.throws(() => db.prepare(sql`SELECT ${1}, ?`).get());
        equal(db.prepare('SELECT count(*) AS n FROM users').get().n, 1);
    } finally { db.close(); }
});
