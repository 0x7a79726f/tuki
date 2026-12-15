# node:sqlite

Tuki bundles SQLite and exposes synchronous databases through the Node.js module
`node:sqlite`. No system SQLite installation or native addon is needed.

```js
import { DatabaseSync } from 'node:sqlite';

const db = new DatabaseSync(':memory:');
db.exec('CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT)');
db.prepare('INSERT INTO users(name) VALUES (?)').run('Alice');
console.log(db.prepare('SELECT * FROM users').all());
db.close();
```

## WAL mode

```js
const db = new DatabaseSync(import.meta.dirname + '/test.db', { wal: true });
```

The default is `false`, which leaves the database's journal mode unchanged.
Setting `wal: true` enables write-ahead logging on each open and throws if
SQLite cannot switch modes, including for in-memory databases. It cannot be
combined with `readOnly: true`. WAL persists in the database file after closing.

## Tuki SQL template tag

Tuki also exports `sql`, which is not a Node.js API. Interpolated values become
bound parameters instead of being concatenated into SQL. The tag returns a
frozen object with `text` and `values` that you can pass to `prepare()` or `exec()`.

```js
import { DatabaseSync, sql } from 'node:sqlite';

const db = new DatabaseSync(':memory:');
db.exec('CREATE TABLE users (name TEXT)');
const name = "O'Reilly";
db.exec(sql`INSERT INTO users VALUES (${name})`);
console.log(db.prepare(sql`SELECT * FROM users WHERE name = ${name}`).get());
db.close();
```

A tagged query represents one statement and supplies all of its parameters.
Do not mix manual placeholders with template interpolations or interpolate
identifiers, operators, keywords or other SQL fragments. The tag is for data
values only. Use a string with manually bound parameters for other queries.

## Supported operations

The module supports database lifecycle, string paths, transactions, prepared statements,
positional and named bindings, row objects and arrays, BigInts, BLOBs, lazy
iteration, SQL and column metadata, timeout, foreign-key and defensive options,
and opt-in SQLite extension loading.

Unsupported operations include user-defined scalar/aggregate/window functions, session
changesets, backup, authorizer callbacks, SQLTagStore, URL/Buffer database paths,
and other Node-specific APIs. All operations are synchronous and can block the
runtime thread.
