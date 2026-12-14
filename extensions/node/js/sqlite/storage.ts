import { DatabaseSync } from 'node:sqlite';
import { primordials } from 'tuki:core/primordials';

const {
    ObjectCreate,
    ObjectDefineProperty,
    ObjectFreeze,
    ObjectGetOwnPropertyDescriptor,
    ObjectPrototypeHasOwnProperty,
    ReflectGet,
    ReflectHas,
    ReflectOwnKeys,
    ReflectDefineProperty,
    ReflectDeleteProperty,
    WeakMap,
    WeakMapPrototypeGet,
    WeakMapPrototypeSet,
    Proxy,
    String,
    TypeError,
    DOMException,
    JSONStringify,
    JSONParse,
    SymbolToStringTag,
    Number,
    ArrayPrototypePush,
    ArrayPrototypeIncludes,
} = primordials;
const token = ObjectFreeze({});
const stores = new WeakMap<object, DatabaseSync>();
const quota = 10 * 1024 * 1024;
function dbFor(receiver: unknown): DatabaseSync {
    const db = WeakMapPrototypeGet(stores, receiver as object);
    if (!db) throw new TypeError('Illegal invocation');
    return db;
}
function required(actual: number, count: number): void {
    if (actual < count) throw new TypeError('Insufficient arguments');
}
function text(value: unknown): string {
    if (typeof value === 'symbol') throw new TypeError('Cannot convert a Symbol value to a string');
    return String(value);
}
function get(db: DatabaseSync, sql: string, ...args: any[]): any {
    const stmt = db.prepare(sql);
    try {
        return stmt.get(...args);
    } finally {
        stmt.close();
    }
}
function run(db: DatabaseSync, sql: string, ...args: any[]): void {
    const stmt = db.prepare(sql);
    try {
        stmt.run(...args);
    } finally {
        stmt.close();
    }
}
function read(db: DatabaseSync, key: string): string | null {
    const row = get(db, 'SELECT value FROM tuki_web_storage WHERE key = ?', JSONStringify(key));
    return row === undefined ? null : JSONParse(row.value);
}
function write(db: DatabaseSync, key: string, value: string): void {
    const encoded = JSONStringify(key);
    const size = (key.length + value.length) * 2;
    db.exec('BEGIN IMMEDIATE');
    try {
        const row = get(
            db,
            'SELECT COALESCE(SUM(size),0) AS total FROM tuki_web_storage WHERE key != ?',
            encoded,
        );
        if (row.total + size > quota)
            throw new DOMException('Storage quota exceeded', 'QuotaExceededError');
        run(
            db,
            'INSERT INTO tuki_web_storage (key,value,size) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,size=excluded.size',
            encoded,
            JSONStringify(value),
            size,
        );
        db.exec('COMMIT');
    } catch (error) {
        db.exec('ROLLBACK');
        throw error;
    }
}
function remove(db: DatabaseSync, key: string): void {
    run(db, 'DELETE FROM tuki_web_storage WHERE key = ?', JSONStringify(key));
}
function keys(db: DatabaseSync): string[] {
    const stmt = db.prepare('SELECT key FROM tuki_web_storage ORDER BY rowid');
    try {
        const rows = stmt.all() as { key: string }[];
        const names: string[] = [];
        for (let i = 0; i < rows.length; i++) ArrayPrototypePush(names, JSONParse(rows[i].key));
        return names;
    } finally {
        stmt.close();
    }
}

export class Storage {
    constructor(key?: object) {
        if (key !== token) {
            const error = new TypeError('Illegal constructor') as TypeError & { code: string };
            error.code = 'ERR_ILLEGAL_CONSTRUCTOR';
            throw error;
        }
    }
    get length(): number {
        return get(dbFor(this), 'SELECT COUNT(*) AS count FROM tuki_web_storage').count;
    }
    key(index: number): string | null {
        const db = dbFor(this);
        required(arguments.length, 1);
        const row = get(
            db,
            'SELECT key FROM tuki_web_storage ORDER BY rowid LIMIT 1 OFFSET ?',
            Number(index) >>> 0,
        );
        return row === undefined ? null : JSONParse(row.key);
    }
    getItem(key: string): string | null {
        const db = dbFor(this);
        required(arguments.length, 1);
        return read(db, text(key));
    }
    setItem(key: string, value: string): void {
        const db = dbFor(this);
        required(arguments.length, 2);
        write(db, text(key), text(value));
    }
    removeItem(key: string): void {
        const db = dbFor(this);
        required(arguments.length, 1);
        remove(db, text(key));
    }
    clear(): void {
        dbFor(this).exec('DELETE FROM tuki_web_storage');
    }
}
const members = ['length', 'key', 'getItem', 'setItem', 'removeItem', 'clear'];
for (let i = 0; i < members.length; i++)
    ObjectDefineProperty(Storage.prototype, members[i], { enumerable: true });
ObjectDefineProperty(Storage.prototype, SymbolToStringTag, {
    value: 'Storage',
    configurable: true,
});

export function createStorage(path: string): Storage {
    const db = new DatabaseSync(path, { timeout: 5000 });
    db.exec(
        'CREATE TABLE IF NOT EXISTS tuki_web_storage (key TEXT UNIQUE NOT NULL, value TEXT NOT NULL, size INTEGER NOT NULL)',
    );
    const target = new Storage(token);
    const proxy = new Proxy(target, {
        get(target, property, receiver) {
            if (typeof property !== 'string' || ReflectHas(target, property))
                return ReflectGet(target, property, receiver);
            return read(db, property) ?? undefined;
        },
        set(_target, property, value) {
            if (typeof property !== 'string')
                return ReflectDefineProperty(target, property, {
                    value,
                    writable: true,
                    configurable: true,
                    enumerable: true,
                });
            write(db, property, text(value));
            return true;
        },
        has(target, property) {
            return (
                ReflectHas(target, property) ||
                (typeof property === 'string' && read(db, property) !== null)
            );
        },
        deleteProperty(target, property) {
            if (typeof property !== 'string') return ReflectDeleteProperty(target, property);
            remove(db, property);
            return true;
        },
        ownKeys(target) {
            const own = ReflectOwnKeys(target);
            const stored = keys(db);
            for (let i = 0; i < stored.length; i++) {
                if (!ArrayPrototypeIncludes(own, stored[i])) ArrayPrototypePush(own, stored[i]);
            }
            return own;
        },
        getOwnPropertyDescriptor(target, property) {
            const own = ObjectGetOwnPropertyDescriptor(target, property);
            if (own !== undefined || typeof property !== 'string' || ReflectHas(target, property))
                return own;
            const value = read(db, property);
            return value === null
                ? undefined
                : { value, writable: true, enumerable: true, configurable: true };
        },
        defineProperty(target, property, descriptor) {
            if (typeof property !== 'string')
                return ReflectDefineProperty(target, property, descriptor);
            if (
                descriptor.configurable === false ||
                descriptor.get ||
                descriptor.set ||
                !ObjectPrototypeHasOwnProperty(descriptor, 'value')
            )
                return false;
            write(db, property, text(descriptor.value));
            return true;
        },
        preventExtensions() {
            return false;
        },
    });
    WeakMapPrototypeSet(stores, target, db);
    WeakMapPrototypeSet(stores, proxy, db);
    return proxy;
}
