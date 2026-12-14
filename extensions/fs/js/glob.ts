// Filesystem traversal adapted from Node.js v24.22.1 lib/internal/fs/glob.js.
// Pattern compilation and matching stay in Rust. See THIRD_PARTY_NOTICES.md.
import { primordials } from 'tuki:core/primordials';
import { globCompile, globMatch, globParts, globSets, globTest } from 'tuki:node/ops';
import { nativePath } from 'tuki:node/path-impl';
import { platform } from 'node:process';
import { invalidArgType, validateBoolean, validateObject, validateString } from 'tuki:node/errors';
import { toPathIfFileURL } from 'tuki:fs/helpers';
import {
    Dirent,
    lstatSync,
    lstatAsync as lstat,
    readdirSync,
    readdirPromise as readdir,
    realpathSync,
    realpathAsync,
    statSync,
    statAsync as stat,
} from 'tuki:fs/path_api';

const {
    ArrayIsArray,
    ArrayPrototypePop,
    ArrayPrototypePush,
    ArrayPrototypeSome,
    Promise,
    PromisePrototypeThen,
    Map: MapCtor,
    MapPrototypeGet,
    MapPrototypeSet,
    MapPrototypeHas,
    MapPrototypeEntries,
    MapIteratorPrototypeNext,
    MapPrototypeClear,
    Set: SetCtor,
    SetPrototypeAdd,
    SetPrototypeHas,
    SetPrototypeValues,
    SetPrototypeGetSize,
    SetIteratorPrototypeNext,
    ObjectFreeze,
    ObjectSetPrototypeOf,
    StringPrototypeEndsWith,
} = primordials;
const SymbolIterator: typeof Symbol.iterator = primordials.SymbolIterator;
const { join, resolve, basename, isAbsolute, dirname } = nativePath;
const isWindows = platform === 'win32';
const isMacOS = platform === 'darwin';
const kEmptyObject: Record<never, never> = ObjectFreeze({ __proto__: null });
const realpath = (path) => realpathAsync(path, undefined, true);
const ArrayPrototypeAt = (array, index) => array[index < 0 ? array.length + index : index];

function ArrayFrom(values, map = (value) => value) {
    const result = [];

    for (const value of values) {
        ArrayPrototypePush(result, map(value));
    }

    return result;
}

function ArrayPrototypeMap(values, map) {
    const result = [];

    for (let i = 0; i < values.length; i++) {
        ArrayPrototypePush(result, map(values[i], i));
    }

    return result;
}

function ArrayPrototypeFlatMap(values, map) {
    const result = [];

    for (let i = 0; i < values.length; i++) {
        const entries = map(values[i], i);
        for (let j = 0; j < entries.length; j++) {
            ArrayPrototypePush(result, entries[j]);
        }
    }

    return result;
}

// Own iterator methods avoid consulting user-modifiable collection prototypes.
class SafeSet {
    #values = new SetCtor();

    add(value) {
        SetPrototypeAdd(this.#values, value);
        return this;
    }

    has(value) {
        return SetPrototypeHas(this.#values, value);
    }

    get size() {
        return SetPrototypeGetSize(this.#values);
    }

    values() {
        const iterator = SetPrototypeValues(this.#values);
        return {
            __proto__: null,
            next: () => SetIteratorPrototypeNext(iterator),
            [SymbolIterator]() {
                return this;
            },
        };
    }

    [SymbolIterator]() {
        return this.values();
    }

    forEach(callback) {
        for (const value of this) {
            callback(value);
        }
    }
}

class SafeMap {
    #values = new MapCtor();

    get(key) {
        return MapPrototypeGet(this.#values, key);
    }

    has(key) {
        return MapPrototypeHas(this.#values, key);
    }

    set(key, value) {
        MapPrototypeSet(this.#values, key, value);
    }

    clear() {
        MapPrototypeClear(this.#values);
    }

    forEach(callback) {
        const iterator = MapPrototypeEntries(this.#values);
        while (true) {
            const entry = MapIteratorPrototypeNext(iterator);
            if (entry.done) {
                return;
            }
            callback(entry.value[1], entry.value[0]);
        }
    }
}

ObjectSetPrototypeOf(SafeMap.prototype, null);
ObjectSetPrototypeOf(SafeSet.prototype, null);
ObjectFreeze(SafeMap.prototype);
ObjectFreeze(SafeSet.prototype);

function validateStringArray(value, name) {
    if (!ArrayIsArray(value)) {
        throw invalidArgType(name, 'an instance of Array', value);
    }

    for (let i = 0; i < value.length; i++) {
        validateString(value[i], `${name}[${i}]`);
    }
}

function direntFromStats(path, stat) {
    let type = 0;
    if (stat.isFile()) type = 1;
    else if (stat.isDirectory()) type = 2;
    else if (stat.isSymbolicLink()) type = 3;
    else if (stat.isFIFO()) type = 4;
    else if (stat.isSocket()) type = 5;
    else if (stat.isCharacterDevice()) type = 6;
    else if (stat.isBlockDevice()) type = 7;

    return new Dirent(basename(path), type, dirname(path));
}

async function getDirent(path) {
    let stat;

    try {
        stat = await lstat(path, undefined);
    } catch {
        return null;
    }

    return direntFromStats(path, stat);
}

function getDirentSync(path) {
    let stat;

    try {
        stat = lstatSync(path, undefined);
    } catch {
        return null;
    }

    return direntFromStats(path, stat);
}

function validateStringArrayOrFunction(value, name) {
    if (ArrayIsArray(value)) {
        for (let i = 0; i < value.length; ++i) {
            if (typeof value[i] !== 'string') {
                throw invalidArgType(`${name}[${i}]`, 'of type string', value[i]);
            }
        }
        return;
    }

    if (typeof value !== 'function') {
        throw invalidArgType(name, 'of type function or string[]', value);
    }
}

function createMatcher(pattern, options: { nocaseMagicOnly?: boolean } = kEmptyObject) {
    const handle = globCompile(
        pattern,
        isWindows,
        isWindows || isMacOS,
        options.nocaseMagicOnly !== false,
    );

    return {
        handle,
        set: globSets(handle),
        globParts: globParts(handle),
        match(value) {
            return globMatch(handle, value);
        },
    };
}

function cloneSet(values) {
    const cloned = new SafeSet();
    for (const value of values) {
        cloned.add(value);
    }

    return cloned;
}

// Match Node by ignoring unreadable paths and paths removed during traversal.
class Cache {
    #cache = new SafeMap();
    #statsCache = new SafeMap();
    #followStatsCache = new SafeMap();
    #readdirCache = new SafeMap();
    #realpathCache = new SafeMap();

    stat(path) {
        const cached = this.#statsCache.get(path);
        if (cached) {
            return cached;
        }
        const promise = getDirent(path);
        this.#statsCache.set(path, promise);
        return promise;
    }

    statSync(path) {
        const cached = this.#statsCache.get(path);
        // Do not return a promise from a sync function.
        if (cached && !(cached instanceof Promise)) {
            return cached;
        }
        const val = getDirentSync(path);
        this.#statsCache.set(path, val);
        return val;
    }

    followStat(path) {
        const cached = this.#followStatsCache.get(path);
        if (cached) {
            return cached;
        }
        const promise = PromisePrototypeThen(stat(path, undefined), null, () => null);
        this.#followStatsCache.set(path, promise);
        return promise;
    }

    followStatSync(path) {
        const cached = this.#followStatsCache.get(path);
        if (cached && !(cached instanceof Promise)) {
            return cached;
        }
        let val;
        try {
            val = statSync(path, undefined);
        } catch {
            val = null;
        }
        this.#followStatsCache.set(path, val);
        return val;
    }

    realpath(path) {
        const cached = this.#realpathCache.get(path);
        if (cached) {
            return cached;
        }
        const promise = PromisePrototypeThen(realpath(path), null, () => null);
        this.#realpathCache.set(path, promise);
        return promise;
    }

    realpathSync(path) {
        const cached = this.#realpathCache.get(path);
        if (cached && !(cached instanceof Promise)) {
            return cached;
        }
        let val;
        try {
            val = realpathSync(path, undefined, true);
        } catch {
            val = null;
        }
        this.#realpathCache.set(path, val);
        return val;
    }

    addToStatCache(path, val) {
        this.#statsCache.set(path, val);
    }

    async readdir(path) {
        const cached = this.#readdirCache.get(path);
        if (cached) {
            return cached;
        }
        const promise = PromisePrototypeThen(
            readdir(path, { __proto__: null, withFileTypes: true }),
            null,
            () => [],
        );
        this.#readdirCache.set(path, promise);
        return promise;
    }

    readdirSync(path) {
        const cached = this.#readdirCache.get(path);
        if (cached) {
            return cached;
        }
        let val;
        try {
            val = readdirSync(path, { __proto__: null, withFileTypes: true });
        } catch {
            val = [];
        }
        this.#readdirCache.set(path, val);
        return val;
    }

    add(path, pattern) {
        let cache = this.#cache.get(path);
        if (!cache) {
            cache = new SafeSet();
            this.#cache.set(path, cache);
        }
        const originalSize = cache.size;
        pattern.indexes.forEach((index) => cache.add(pattern.cacheKey(index)));
        return cache.size !== originalSize + pattern.indexes.size;
    }

    seen(path, pattern, index) {
        return this.#cache.get(path)?.has(pattern.cacheKey(index));
    }
}

class Pattern {
    #pattern;
    #handle;
    #setIndex;
    #globStrings;
    indexes;
    symlinks;
    realpaths;
    last;

    constructor(
        pattern,
        globStrings,
        indexes,
        symlinks,
        handle,
        setIndex,
        realpaths = new SafeSet(),
    ) {
        this.#pattern = pattern;
        this.#handle = handle;
        this.#setIndex = setIndex;
        this.#globStrings = globStrings;
        this.indexes = indexes;
        this.symlinks = symlinks;
        this.realpaths = realpaths;
        this.last = pattern.length - 1;
    }

    isLast(isDirectory) {
        return (
            this.indexes.has(this.last) ||
            (this.at(-1) === '' &&
                isDirectory &&
                this.indexes.has(this.last - 1) &&
                this.at(-2) === null)
        );
    }

    isFirst() {
        return this.indexes.has(0);
    }

    get hasSeenSymlinks() {
        return ArrayPrototypeSome(ArrayFrom(this.indexes), (i) => !this.symlinks.has(i));
    }

    at(index) {
        return ArrayPrototypeAt(this.#pattern, index);
    }

    child(indexes, symlinks = new SafeSet(), realpaths = this.realpaths) {
        return new Pattern(
            this.#pattern,
            this.#globStrings,
            indexes,
            symlinks,
            this.#handle,
            this.#setIndex,
            realpaths,
        );
    }

    test(index, path) {
        return globTest(this.#handle, this.#setIndex, index, path);
    }

    cacheKey(index) {
        let key = '';
        for (let i = index; i < this.#globStrings.length; i++) {
            key += this.#globStrings[i];
            if (i !== this.#globStrings.length - 1) {
                key += '/';
            }
        }
        return key;
    }
}

class ResultSet {
    #values = new SafeSet();
    #root = '.';
    #isExcluded = (_value) => false;

    setup(root, isExcludedFn) {
        this.#root = root;
        this.#isExcluded = isExcludedFn;
    }

    add(value) {
        if (this.#isExcluded(resolve(this.#root, value))) {
            return false;
        }
        this.#values.add(value);
        return true;
    }

    has(value) {
        return this.#values.has(value);
    }

    [SymbolIterator]() {
        return this.#values.values();
    }
}

interface GlobOptions {
    cwd?: string | URL;
    exclude?: string[] | ((entry: string | Dirent) => boolean);
    followSymlinks?: boolean;
    withFileTypes?: boolean;
}

export class Glob {
    #root;
    #exclude;
    #cache = new Cache();
    #results = new ResultSet();
    #queue = [];
    #subpatterns = new SafeMap();
    #patterns;
    #withFileTypes;
    #followSymlinks = false;
    #isExcluded = (_value) => false;
    constructor(pattern, options: GlobOptions = kEmptyObject) {
        validateObject(options, 'options');
        const { exclude, cwd, followSymlinks, withFileTypes } = options;
        this.#root = cwd == null ? '.' : toPathIfFileURL(cwd);
        if (followSymlinks != null) {
            validateBoolean(followSymlinks, 'options.followSymlinks');
            this.#followSymlinks = followSymlinks;
        }
        this.#withFileTypes = !!withFileTypes;
        if (exclude != null) {
            validateStringArrayOrFunction(exclude, 'options.exclude');
            if (ArrayIsArray(exclude)) {
                // Convert the path part of exclude patterns to absolute paths for
                // consistent comparison before instantiating matchers.
                const matchers = ArrayPrototypeMap(exclude, (pattern) =>
                    resolve(this.#root, pattern),
                );
                // Exclude matching is a pure string comparison with no filesystem
                // lookups, so unlike include patterns, literal patterns must also
                // match case-insensitively on case-insensitive platforms.
                const exclusions = ArrayPrototypeMap(matchers, (pattern) =>
                    createMatcher(pattern, { nocaseMagicOnly: false }),
                );
                this.#isExcluded = (value) =>
                    ArrayPrototypeSome(exclusions, (matcher) => matcher.match(value));
                this.#results.setup(this.#root, this.#isExcluded);
            } else {
                this.#exclude = exclude;
            }
        }
        let patterns;
        if (typeof pattern === 'object') {
            validateStringArray(pattern, 'patterns');
            patterns = pattern;
        } else {
            validateString(pattern, 'patterns');
            patterns = [pattern];
        }
        const matchers = ArrayPrototypeMap(patterns, (pattern) => createMatcher(pattern));
        this.#patterns = ArrayPrototypeFlatMap(matchers, (matcher) =>
            ArrayPrototypeMap(
                matcher.set,
                (pattern, i) =>
                    new Pattern(
                        pattern,
                        matcher.globParts[i],
                        new SafeSet().add(0),
                        new SafeSet(),
                        matcher.handle,
                        i,
                    ),
            ),
        );
    }

    globSync() {
        ArrayPrototypePush(this.#queue, { __proto__: null, path: '.', patterns: this.#patterns });
        while (this.#queue.length > 0) {
            const item = ArrayPrototypePop(this.#queue);
            for (let i = 0; i < item.patterns.length; i++) {
                this.#addSubpatterns(item.path, item.patterns[i]);
            }
            this.#subpatterns.forEach((patterns, path) =>
                ArrayPrototypePush(this.#queue, { __proto__: null, path, patterns }),
            );
            this.#subpatterns.clear();
        }
        return ArrayFrom(
            this.#results,
            this.#withFileTypes
                ? (path) => this.#cache.statSync(isAbsolute(path) ? path : join(this.#root, path))
                : undefined,
        );
    }

    #isDirectorySync(path, stat, pattern) {
        if (stat?.isDirectory()) {
            return true;
        }
        if (!stat?.isSymbolicLink()) {
            return false;
        }
        if (this.#followSymlinks) {
            return !!this.#cache.followStatSync(path)?.isDirectory();
        }
        return pattern.hasSeenSymlinks;
    }

    async #isDirectory(path, stat, pattern) {
        if (stat?.isDirectory()) {
            return true;
        }
        if (!stat?.isSymbolicLink()) {
            return false;
        }
        if (this.#followSymlinks) {
            return !!(await this.#cache.followStat(path))?.isDirectory();
        }
        return pattern.hasSeenSymlinks;
    }

    #nextRealpathsSync(path, isDirectory, pattern) {
        if (!this.#followSymlinks || !isDirectory) {
            return pattern.realpaths;
        }
        const real = this.#cache.realpathSync(path);
        if (real === null) {
            return pattern.realpaths;
        }
        const realpaths = cloneSet(pattern.realpaths);
        realpaths.add(real);
        return realpaths;
    }

    async #nextRealpaths(path, isDirectory, pattern) {
        if (!this.#followSymlinks || !isDirectory) {
            return pattern.realpaths;
        }
        const real = await this.#cache.realpath(path);
        if (real === null) {
            return pattern.realpaths;
        }
        const realpaths = cloneSet(pattern.realpaths);
        realpaths.add(real);
        return realpaths;
    }

    async #isCyclic(path, isDirectory, pattern) {
        if (!this.#followSymlinks || !isDirectory) {
            return false;
        }
        const real = await this.#cache.realpath(path);
        return real !== null && pattern.realpaths.has(real);
    }

    #isCyclicSync(path, isDirectory, pattern) {
        if (!this.#followSymlinks || !isDirectory) {
            return false;
        }
        const real = this.#cache.realpathSync(path);
        return real !== null && pattern.realpaths.has(real);
    }

    #addSubpattern(path, pattern) {
        if (this.#isExcluded(path)) {
            return;
        }
        const fullpath = resolve(this.#root, path);

        // If path is a directory, add trailing slash and test patterns again.
        if (this.#isExcluded(`${fullpath}/`) && this.#cache.statSync(fullpath)?.isDirectory()) {
            return;
        }

        if (this.#exclude) {
            if (this.#withFileTypes) {
                const stat = this.#cache.statSync(resolve(this.#root, path));
                if (stat !== null) {
                    if (this.#exclude(stat)) {
                        return;
                    }
                }
            } else if (this.#exclude(path)) {
                return;
            }
        }
        if (!this.#subpatterns.has(path)) {
            this.#subpatterns.set(path, [pattern]);
        } else {
            ArrayPrototypePush(this.#subpatterns.get(path), pattern);
        }
    }

    async #addSubpatternAsync(path, pattern) {
        if (this.#isExcluded(path)) {
            return;
        }
        const fullpath = resolve(this.#root, path);

        // If path is a directory, add trailing slash and test patterns again.
        if (this.#isExcluded(`${fullpath}/`) && (await this.#cache.stat(fullpath))?.isDirectory()) {
            return;
        }

        if (this.#exclude) {
            if (this.#withFileTypes) {
                const stat = await this.#cache.stat(resolve(this.#root, path));
                if (stat !== null) {
                    if (this.#exclude(stat)) {
                        return;
                    }
                }
            } else if (this.#exclude(path)) {
                return;
            }
        }
        if (!this.#subpatterns.has(path)) {
            this.#subpatterns.set(path, [pattern]);
        } else {
            ArrayPrototypePush(this.#subpatterns.get(path), pattern);
        }
    }

    #addSubpatterns(path, pattern) {
        const seen = this.#cache.add(path, pattern);
        if (seen) {
            return;
        }
        const fullpath = resolve(this.#root, path);
        const stat = this.#cache.statSync(fullpath);
        const last = pattern.last;
        const isDirectory = this.#isDirectorySync(fullpath, stat, pattern);
        const isLast = pattern.isLast(isDirectory);
        const isFirst = pattern.isFirst();

        if (this.#isExcluded(fullpath)) {
            return;
        }
        if (
            isFirst &&
            isWindows &&
            typeof pattern.at(0) === 'string' &&
            StringPrototypeEndsWith(pattern.at(0), ':')
        ) {
            // Absolute path, go to root
            this.#addSubpattern(`${pattern.at(0)}\\`, pattern.child(new SafeSet().add(1)));
            return;
        }
        if (isFirst && pattern.at(0) === '') {
            // Absolute path, go to root
            this.#addSubpattern('/', pattern.child(new SafeSet().add(1)));
            return;
        }
        if (isFirst && pattern.at(0) === '..') {
            // Start with .., go to parent
            this.#addSubpattern('../', pattern.child(new SafeSet().add(1)));
            return;
        }
        if (isFirst && pattern.at(0) === '.') {
            // Start with ., proceed
            this.#addSubpattern('.', pattern.child(new SafeSet().add(1)));
            return;
        }

        if (isLast && typeof pattern.at(-1) === 'string') {
            // Add result if it exists
            const p = pattern.at(-1);
            const stat = this.#cache.statSync(join(fullpath, p));
            if (stat && (p || isDirectory)) {
                this.#results.add(join(path, p));
            }
            if (pattern.indexes.size === 1 && pattern.indexes.has(last)) {
                return;
            }
        } else if (
            isLast &&
            pattern.at(-1) === null &&
            (path !== '.' || pattern.at(0) === '.' || (last === 0 && stat))
        ) {
            // If pattern ends with **, add to results
            // if path is ".", add it only if pattern starts with "." or pattern is exactly "**"
            this.#results.add(path);
        }

        if (!isDirectory || this.#isCyclicSync(fullpath, isDirectory, pattern)) {
            return;
        }

        const nextRealpaths = this.#nextRealpathsSync(fullpath, isDirectory, pattern);

        let children;
        const firstPattern =
            pattern.indexes.size === 1 && pattern.at(pattern.indexes.values().next().value);
        if (typeof firstPattern === 'string') {
            const stat = this.#cache.statSync(join(fullpath, firstPattern));
            if (stat) {
                stat.name = firstPattern;
                children = [stat];
            } else {
                return;
            }
        } else {
            children = this.#cache.readdirSync(fullpath);
        }

        for (let i = 0; i < children.length; i++) {
            const entry = children[i];
            const entryPath = join(path, entry.name);
            const entryFullpath = join(fullpath, entry.name);
            this.#cache.addToStatCache(entryFullpath, entry);
            const entryIsDirectory =
                entry.isDirectory() ||
                (this.#followSymlinks &&
                    entry.isSymbolicLink() &&
                    !!this.#cache.followStatSync(entryFullpath)?.isDirectory());

            const subPatterns = new SafeSet();
            const nSymlinks = new SafeSet();
            for (const index of pattern.indexes) {
                // For each child, check potential patterns
                const current = pattern.at(index);
                const nextIndex = index + 1;
                const next = pattern.at(nextIndex);
                const fromSymlink = !this.#followSymlinks && pattern.symlinks.has(index);

                if (current === null) {
                    const isDot = entry.name[0] === '.';
                    const nextMatches = pattern.test(nextIndex, entry.name);

                    let nextNonGlobIndex = nextIndex;
                    while (pattern.at(nextNonGlobIndex) === null) {
                        nextNonGlobIndex++;
                    }

                    const matchesDot = isDot && pattern.test(nextNonGlobIndex, entry.name);

                    if (
                        (isDot && !matchesDot) ||
                        (this.#exclude && this.#exclude(this.#withFileTypes ? entry : entry.name))
                    ) {
                        continue;
                    }
                    if (!fromSymlink && entryIsDirectory) {
                        // If directory, add ** to its potential patterns
                        subPatterns.add(index);
                    } else if (!fromSymlink && index === last) {
                        // If ** is last, add to results
                        this.#results.add(entryPath);
                    }

                    // Any pattern after ** is also a potential pattern
                    // so we can already test it here
                    if (nextMatches && nextIndex === last && !isLast) {
                        // If next pattern is the last one, add to results
                        this.#results.add(entryPath);
                    } else if (nextMatches && entryIsDirectory) {
                        // Pattern matched, meaning two patterns forward
                        // are also potential patterns
                        // e.g **/b/c when entry is a/b - add c to potential patterns
                        subPatterns.add(index + 2);
                    }
                    if (
                        (nextMatches || pattern.at(0) === '.') &&
                        entryIsDirectory &&
                        !fromSymlink
                    ) {
                        // If pattern after ** matches, or pattern starts with "."
                        // and entry is a directory, add to potential patterns
                        subPatterns.add(nextIndex);
                    }

                    if (!this.#followSymlinks && entry.isSymbolicLink()) {
                        nSymlinks.add(index);
                    }

                    if (next === '..' && entryIsDirectory) {
                        // In case pattern is "**/..",
                        // both parent and current directory should be added to the queue
                        // if this is the last pattern, add to results instead
                        const parent = join(path, '..');
                        if (nextIndex < last) {
                            if (
                                !this.#subpatterns.has(path) &&
                                !this.#cache.seen(path, pattern, nextIndex + 1)
                            ) {
                                this.#subpatterns.set(path, [
                                    pattern.child(new SafeSet().add(nextIndex + 1)),
                                ]);
                            }
                            if (
                                !this.#subpatterns.has(parent) &&
                                !this.#cache.seen(parent, pattern, nextIndex + 1)
                            ) {
                                this.#subpatterns.set(parent, [
                                    pattern.child(new SafeSet().add(nextIndex + 1)),
                                ]);
                            }
                        } else {
                            if (!this.#cache.seen(path, pattern, nextIndex)) {
                                this.#cache.add(path, pattern.child(new SafeSet().add(nextIndex)));
                                this.#results.add(path);
                            }
                            if (
                                !this.#cache.seen(path, pattern, nextIndex) ||
                                !this.#cache.seen(parent, pattern, nextIndex)
                            ) {
                                this.#cache.add(
                                    parent,
                                    pattern.child(new SafeSet().add(nextIndex)),
                                );
                                this.#results.add(parent);
                            }
                        }
                    }
                }
                if (typeof current === 'string') {
                    if (pattern.test(index, entry.name) && index !== last) {
                        // If current pattern matches entry name
                        // the next pattern is a potential pattern
                        subPatterns.add(nextIndex);
                    } else if (current === '.' && pattern.test(nextIndex, entry.name)) {
                        // If current pattern is ".", proceed to test next pattern
                        if (nextIndex === last) {
                            this.#results.add(entryPath);
                        } else {
                            subPatterns.add(nextIndex + 1);
                        }
                    }
                }
                if (current === true && pattern.test(index, entry.name)) {
                    // If current pattern is a regex that matches entry name (e.g *.js)
                    // add next pattern to potential patterns, or to results if it's the last pattern
                    if (index === last) {
                        this.#results.add(entryPath);
                    } else if (entryIsDirectory) {
                        subPatterns.add(nextIndex);
                    }
                }
            }
            if (subPatterns.size > 0) {
                // If there are potential patterns, add to queue
                this.#addSubpattern(
                    entryPath,
                    pattern.child(subPatterns, nSymlinks, nextRealpaths),
                );
            }
        }
    }

    async *glob() {
        ArrayPrototypePush(this.#queue, { __proto__: null, path: '.', patterns: this.#patterns });
        while (this.#queue.length > 0) {
            const item = ArrayPrototypePop(this.#queue);
            for (let i = 0; i < item.patterns.length; i++) {
                yield* this.#iterateSubpatterns(item.path, item.patterns[i]);
            }
            this.#subpatterns.forEach((patterns, path) =>
                ArrayPrototypePush(this.#queue, { __proto__: null, path, patterns }),
            );
            this.#subpatterns.clear();
        }
    }

    async *#iterateSubpatterns(path, pattern) {
        const seen = this.#cache.add(path, pattern);
        if (seen) {
            return;
        }
        const fullpath = resolve(this.#root, path);
        const stat = await this.#cache.stat(fullpath);
        const last = pattern.last;
        const isDirectory = await this.#isDirectory(fullpath, stat, pattern);
        const isLast = pattern.isLast(isDirectory);
        const isFirst = pattern.isFirst();

        if (this.#isExcluded(fullpath)) {
            return;
        }
        if (
            isFirst &&
            isWindows &&
            typeof pattern.at(0) === 'string' &&
            StringPrototypeEndsWith(pattern.at(0), ':')
        ) {
            // Absolute path, go to root
            await this.#addSubpatternAsync(
                `${pattern.at(0)}\\`,
                pattern.child(new SafeSet().add(1)),
            );
            return;
        }
        if (isFirst && pattern.at(0) === '') {
            // Absolute path, go to root
            await this.#addSubpatternAsync('/', pattern.child(new SafeSet().add(1)));
            return;
        }
        if (isFirst && pattern.at(0) === '..') {
            // Start with .., go to parent
            await this.#addSubpatternAsync('../', pattern.child(new SafeSet().add(1)));
            return;
        }
        if (isFirst && pattern.at(0) === '.') {
            // Start with ., proceed
            await this.#addSubpatternAsync('.', pattern.child(new SafeSet().add(1)));
            return;
        }

        if (isLast && typeof pattern.at(-1) === 'string') {
            // Add result if it exists
            const p = pattern.at(-1);
            const stat = await this.#cache.stat(join(fullpath, p));
            if (stat && (p || isDirectory)) {
                const result = join(path, p);
                if (!this.#results.has(result)) {
                    if (this.#results.add(result)) {
                        yield this.#withFileTypes ? stat : result;
                    }
                }
            }
            if (pattern.indexes.size === 1 && pattern.indexes.has(last)) {
                return;
            }
        } else if (
            isLast &&
            pattern.at(-1) === null &&
            (path !== '.' || pattern.at(0) === '.' || (last === 0 && stat))
        ) {
            // If pattern ends with **, add to results
            // if path is ".", add it only if pattern starts with "." or pattern is exactly "**"
            if (!this.#results.has(path)) {
                if (this.#results.add(path)) {
                    yield this.#withFileTypes ? stat : path;
                }
            }
        }

        if (!isDirectory || (await this.#isCyclic(fullpath, isDirectory, pattern))) {
            return;
        }

        const nextRealpaths = await this.#nextRealpaths(fullpath, isDirectory, pattern);

        let children;
        const firstPattern =
            pattern.indexes.size === 1 && pattern.at(pattern.indexes.values().next().value);
        if (typeof firstPattern === 'string') {
            const stat = await this.#cache.stat(join(fullpath, firstPattern));
            if (stat) {
                stat.name = firstPattern;
                children = [stat];
            } else {
                return;
            }
        } else {
            children = await this.#cache.readdir(fullpath);
        }

        for (let i = 0; i < children.length; i++) {
            const entry = children[i];
            const entryPath = join(path, entry.name);
            const entryFullpath = join(fullpath, entry.name);
            this.#cache.addToStatCache(entryFullpath, entry);
            const entryIsDirectory =
                entry.isDirectory() ||
                (this.#followSymlinks &&
                    entry.isSymbolicLink() &&
                    !!(await this.#cache.followStat(entryFullpath))?.isDirectory());

            const subPatterns = new SafeSet();
            const nSymlinks = new SafeSet();
            for (const index of pattern.indexes) {
                // For each child, check potential patterns
                const current = pattern.at(index);
                const nextIndex = index + 1;
                const next = pattern.at(nextIndex);
                const fromSymlink = !this.#followSymlinks && pattern.symlinks.has(index);

                if (current === null) {
                    const isDot = entry.name[0] === '.';
                    const nextMatches = pattern.test(nextIndex, entry.name);

                    let nextNonGlobIndex = nextIndex;
                    while (pattern.at(nextNonGlobIndex) === null) {
                        nextNonGlobIndex++;
                    }

                    const matchesDot = isDot && pattern.test(nextNonGlobIndex, entry.name);

                    if (
                        (isDot && !matchesDot) ||
                        (this.#exclude && this.#exclude(this.#withFileTypes ? entry : entry.name))
                    ) {
                        continue;
                    }
                    if (!fromSymlink && entryIsDirectory) {
                        // If directory, add ** to its potential patterns
                        subPatterns.add(index);
                    } else if (!fromSymlink && index === last) {
                        // If ** is last, add to results
                        if (!this.#results.has(entryPath) && this.#results.add(entryPath)) {
                            yield this.#withFileTypes ? entry : entryPath;
                        }
                    }

                    // Any pattern after ** is also a potential pattern
                    // so we can already test it here
                    if (nextMatches && nextIndex === last && !isLast) {
                        // If next pattern is the last one, add to results
                        if (!this.#results.has(entryPath) && this.#results.add(entryPath)) {
                            yield this.#withFileTypes ? entry : entryPath;
                        }
                    } else if (nextMatches && entryIsDirectory) {
                        // Pattern matched, meaning two patterns forward
                        // are also potential patterns
                        // e.g **/b/c when entry is a/b - add c to potential patterns
                        subPatterns.add(index + 2);
                    }
                    if (
                        (nextMatches || pattern.at(0) === '.') &&
                        entryIsDirectory &&
                        !fromSymlink
                    ) {
                        // If pattern after ** matches, or pattern starts with "."
                        // and entry is a directory, add to potential patterns
                        subPatterns.add(nextIndex);
                    }

                    if (!this.#followSymlinks && entry.isSymbolicLink()) {
                        nSymlinks.add(index);
                    }

                    if (next === '..' && entryIsDirectory) {
                        // In case pattern is "**/..",
                        // both parent and current directory should be added to the queue
                        // if this is the last pattern, add to results instead
                        const parent = join(path, '..');
                        if (nextIndex < last) {
                            if (
                                !this.#subpatterns.has(path) &&
                                !this.#cache.seen(path, pattern, nextIndex + 1)
                            ) {
                                this.#subpatterns.set(path, [
                                    pattern.child(new SafeSet().add(nextIndex + 1)),
                                ]);
                            }
                            if (
                                !this.#subpatterns.has(parent) &&
                                !this.#cache.seen(parent, pattern, nextIndex + 1)
                            ) {
                                this.#subpatterns.set(parent, [
                                    pattern.child(new SafeSet().add(nextIndex + 1)),
                                ]);
                            }
                        } else {
                            if (!this.#cache.seen(path, pattern, nextIndex)) {
                                this.#cache.add(path, pattern.child(new SafeSet().add(nextIndex)));
                                if (!this.#results.has(path)) {
                                    if (this.#results.add(path)) {
                                        yield this.#withFileTypes
                                            ? await this.#cache.stat(fullpath)
                                            : path;
                                    }
                                }
                            }
                            if (
                                !this.#cache.seen(path, pattern, nextIndex) ||
                                !this.#cache.seen(parent, pattern, nextIndex)
                            ) {
                                this.#cache.add(
                                    parent,
                                    pattern.child(new SafeSet().add(nextIndex)),
                                );
                                if (!this.#results.has(parent)) {
                                    if (this.#results.add(parent)) {
                                        yield this.#withFileTypes
                                            ? await this.#cache.stat(join(this.#root, parent))
                                            : parent;
                                    }
                                }
                            }
                        }
                    }
                }
                if (typeof current === 'string') {
                    if (pattern.test(index, entry.name) && index !== last) {
                        // If current pattern matches entry name
                        // the next pattern is a potential pattern
                        subPatterns.add(nextIndex);
                    } else if (current === '.' && pattern.test(nextIndex, entry.name)) {
                        // If current pattern is ".", proceed to test next pattern
                        if (nextIndex === last) {
                            if (!this.#results.has(entryPath)) {
                                if (this.#results.add(entryPath)) {
                                    yield this.#withFileTypes ? entry : entryPath;
                                }
                            }
                        } else {
                            subPatterns.add(nextIndex + 1);
                        }
                    }
                }
                if (current === true && pattern.test(index, entry.name)) {
                    // If current pattern is a regex that matches entry name (e.g *.js)
                    // add next pattern to potential patterns, or to results if it's the last pattern
                    if (index === last) {
                        if (!this.#results.has(entryPath)) {
                            if (this.#results.add(entryPath)) {
                                yield this.#withFileTypes ? entry : entryPath;
                            }
                        }
                    } else if (entryIsDirectory) {
                        subPatterns.add(nextIndex);
                    }
                }
            }
            if (subPatterns.size > 0) {
                // If there are potential patterns, add to queue
                await this.#addSubpatternAsync(
                    entryPath,
                    pattern.child(subPatterns, nSymlinks, nextRealpaths),
                );
            }
        }
    }
}
