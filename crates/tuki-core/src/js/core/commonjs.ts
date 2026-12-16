import {
    builtinModules as listBuiltinModules,
    commonjsBuiltin,
    commonjsCompile,
    commonjsResolveExtensions,
    commonjsIdentity,
    commonjsImportedJson,
    commonjsLoad,
    commonjsLoadSource,
    commonjsLookupPaths,
    commonjsRequireModule,
    commonjsResolve,
    isBuiltinModule,
    moduleFormat,
    moduleHookedIdentity,
    registerModuleHooks,
} from 'tuki:core/ops';
import { primordials } from 'tuki:core/primordials';

const {
    Error: ErrorConstructor,
    String: StringConstructor,
    TypeError: TypeErrorConstructor,
    Map: MapConstructor,
    WeakMap: WeakMapConstructor,
    ArrayIsArray,
    ArrayPrototypeIncludes,
    ArrayPrototypeIndexOf,
    ArrayPrototypeJoin,
    ArrayPrototypePush,
    ArrayPrototypeSlice,
    ArrayPrototypeSplice,
    JSONStringify,
    MapPrototypeDelete,
    MapPrototypeGet,
    MapPrototypeSet,
    ObjectCreate,
    ObjectFreeze,
    ObjectKeys,
    ObjectPrototypeHasOwnProperty,
    ReflectApply,
    StringPrototypeLastIndexOf,
    StringPrototypeSlice,
    StringPrototypeStartsWith,
    WeakMapPrototypeGet,
    WeakMapPrototypeSet,
} = primordials;

// Keys are filenames, as in Node. Deleting an entry makes the next require load again.
const cache = ObjectCreate(null);
const identities = new WeakMapConstructor();
const parents = new WeakMapConstructor();
const resolutions = new MapConstructor();
const builtins = new MapConstructor();
type ExtensionHandler = (module: Module, filename: string) => void;
const extensions: Record<string, ExtensionHandler> = ObjectCreate(null);

let mainModule = undefined;

interface HookedResolution {
    url: string;
    format: string | undefined;
}

/** Runs `module.registerHooks()` chains for `require()`. Set only while hooks exist. */
export interface ModuleHooksDispatcher {
    resolveRequire(
        specifier: string,
        parentURL: string | undefined,
        defaultResolve: (specifier: string) => HookedResolution,
    ): HookedResolution;
    loadRequire(url: string, format: string | undefined): { format?: string; source: string };
}

let moduleHooks: ModuleHooksDispatcher | undefined;

/** Install or remove the dispatcher for both `require()` and imports. */
export function setModuleHooks(dispatcher: ModuleHooksDispatcher | undefined): void {
    moduleHooks = dispatcher;
    registerModuleHooks(dispatcher);
}

function codedError(Constructor, code: string, message: string) {
    const error = new Constructor(message);

    error.code = code;

    return error;
}

function describe(value: unknown): string {
    if (value === null || value === undefined) {
        return `Received ${value}`;
    }

    if (typeof value === 'function') {
        return `Received function ${value.name || '<anonymous>'}`;
    }

    if (typeof value === 'object') {
        return 'Received an instance of Object';
    }

    if (typeof value === 'string') {
        return `Received type string (${JSONStringify(value)})`;
    }

    return `Received type ${typeof value} (${StringConstructor(value)})`;
}

function validateString(value: unknown, name: string): void {
    if (typeof value !== 'string') {
        throw codedError(
            TypeErrorConstructor,
            'ERR_INVALID_ARG_TYPE',
            `The "${name}" argument must be of type string. ${describe(value)}`,
        );
    }
}

function dirname(filename: string): string {
    const slash = StringPrototypeLastIndexOf(filename, '/');
    const backslash = StringPrototypeLastIndexOf(filename, '\\');
    const index = slash > backslash ? slash : backslash;

    if (index < 0) {
        return '.';
    }

    // Keep the root, including Windows drive roots such as C:\.
    if (index === 0 || (index === 2 && filename[1] === ':')) {
        return StringPrototypeSlice(filename, 0, index + 1);
    }

    return StringPrototypeSlice(filename, 0, index);
}

function isAbsolutePath(path: string): boolean {
    if (path[0] === '/' || path[0] === '\\') {
        return true;
    }

    return path.length > 2 && path[1] === ':' && (path[2] === '/' || path[2] === '\\');
}

function updateChildren(parent, child, scan: boolean): void {
    const children = parent?.children;

    if (!ArrayIsArray(children)) {
        return;
    }

    if (!scan || !ArrayPrototypeIncludes(children, child)) {
        ArrayPrototypePush(children, child);
    }
}

function removeChild(parent, child): void {
    const children = parent?.children;

    if (!ArrayIsArray(children)) {
        return;
    }

    const index = ArrayPrototypeIndexOf(children, child);

    if (index >= 0) {
        ArrayPrototypeSplice(children, index, 1);
    }
}

// Resolution uses the trusted identity recorded when the module was created.
// A user-assigned filename only selects a filesystem base and never grants private access.
function identityOf(module): string {
    const identity = WeakMapPrototypeGet(identities, module);

    if (identity !== undefined) {
        return identity;
    }

    const filename = module?.filename;

    if (typeof filename === 'string' && isAbsolutePath(filename)) {
        return commonjsIdentity(filename)[0];
    }

    return 'tuki:main';
}

function requireStack(module): string[] {
    const stack = [];
    let current = module;

    while (current && stack.length < 100) {
        const filename = current.filename;

        if (typeof filename === 'string' && !ArrayPrototypeIncludes(stack, filename)) {
            ArrayPrototypePush(stack, filename);
        }

        current = WeakMapPrototypeGet(parents, current);
    }

    return stack;
}

function notFound(request: string, parent) {
    const stack = requireStack(parent);
    let message = `Cannot find module '${request}'`;

    if (stack.length > 0) {
        message += `\nRequire stack:\n- ${ArrayPrototypeJoin(stack, '\n- ')}`;
    }

    const error = codedError(ErrorConstructor, 'MODULE_NOT_FOUND', message);

    error.requireStack = stack;

    return error;
}

function resolveNative(base: string, request: string): [string, string] {
    const names = ObjectKeys(Module._extensions);
    if (names.length === 3 && names[0] === '.js' && names[1] === '.json' && names[2] === '.node') {
        return commonjsResolve(base, request);
    }
    return commonjsResolveExtensions(base, request, names);
}

function resolveFrom(base: string, request: string, parent): [string, string] {
    try {
        return resolveNative(base, request);
    } catch (error) {
        if (error?.code === 'MODULE_NOT_FOUND') {
            throw notFound(request, parent);
        }

        throw error;
    }
}

class Module {
    declare id: string;
    declare path: string;
    declare exports: any;
    declare filename: string | null;
    declare loaded: boolean;
    declare children: Module[];
    declare paths: string[];

    declare static builtinModules: readonly string[];
    declare static createRequire: typeof createRequire;
    declare static isBuiltin: typeof isBuiltin;
    declare static findSourceMap: (path: unknown) => unknown;
    declare static getSourceMapsSupport: () => object;
    declare static Module: typeof Module;
    declare static _cache: Record<string, Module>;
    declare static _extensions: Record<string, ExtensionHandler>;
    declare static _load: typeof originalLoad;
    declare static _resolveFilename: typeof originalResolveFilename;
    declare static _nodeModulePaths: (from: string) => string[];
    declare static wrapper: readonly string[];
    declare static wrap: (script: string) => string;

    constructor(id = '', parent?: Module | null) {
        this.id = id;
        this.path = dirname(id);
        this.exports = {};
        WeakMapPrototypeSet(parents, this, parent);
        updateChildren(parent, this, false);
        this.filename = null;
        this.loaded = false;
        this.children = [];
        this.paths = [];
    }

    _compile(content: string, filename: string): void {
        validateString(content, 'content');
        validateString(filename, 'filename');
        const identity = identityOf(this);
        const sourceIdentity = identity === 'tuki:main' ? commonjsIdentity(filename)[0] : identity;
        const wrapper = commonjsCompile(sourceIdentity, content);
        ReflectApply(wrapper, this.exports, [
            this.exports,
            makeRequire(this),
            this,
            filename,
            dirname(filename),
        ]);
    }

    get parent(): Module | null | undefined {
        return WeakMapPrototypeGet(parents, this);
    }

    require(id: string) {
        validateString(id, 'id');

        if (id === '') {
            throw codedError(
                TypeErrorConstructor,
                'ERR_INVALID_ARG_VALUE',
                "The argument 'id' must be a non-empty string. Received ''",
            );
        }

        if (Module._load !== originalLoad) {
            return Module._load(id, this, false);
        }

        return requireModule(this, id);
    }
}

function loadBuiltin(name: string) {
    let exports = MapPrototypeGet(builtins, name);

    if (exports === undefined) {
        const namespace = commonjsBuiltin(name);

        exports = ObjectPrototypeHasOwnProperty(namespace, 'default')
            ? namespace.default
            : namespace;
        MapPrototypeSet(builtins, name, exports);
    }

    return exports;
}

function requireModule(parent: Module, request: string) {
    if (moduleHooks !== undefined && usesModuleHooks(parent)) {
        return requireWithHooks(parent, request);
    }

    // Tools such as Next.js replace Module._resolveFilename to alias requests. Their
    // result is resolved again, so it may name a built-in or an absolute path.
    if (Module._resolveFilename !== originalResolveFilename) {
        const filename = Module._resolveFilename(request, parent, false);

        validateString(filename, 'filename');

        return requireResolved(
            parent,
            resolveFrom(identityOf(parent), filename, parent),
            undefined,
        );
    }

    const base = identityOf(parent);
    const key = `${base}\0${request}`;
    const known = MapPrototypeGet(resolutions, key);

    if (known !== undefined) {
        const cached = cache[known[1]];

        if (cached !== undefined) {
            updateChildren(parent, cached, true);

            return cached.exports;
        }

        MapPrototypeDelete(resolutions, key);
    }

    return requireResolved(parent, resolveFrom(base, request, parent), key);
}

// Built-in modules never run hooks for their own requests.
function usesModuleHooks(module: Module | null | undefined): boolean {
    const base = identityOf(module);

    return base === 'tuki:main' || StringPrototypeStartsWith(base, 'file:');
}

function defaultHookedResolve(parent: Module, request: string): HookedResolution {
    const base = identityOf(parent);
    let target = request;

    if (Module._resolveFilename !== originalResolveFilename) {
        target = Module._resolveFilename(request, parent, false);
        validateString(target, 'filename');
    }

    // Like Node, only a `node:` request reports the builtin format.
    return {
        url: resolveFrom(base, target, parent)[0],
        format: StringPrototypeStartsWith(request, 'node:') ? 'builtin' : undefined,
    };
}

function resolveWithHooks(parent: Module, request: string): HookedResolution {
    const base = identityOf(parent);
    const parentURL = StringPrototypeStartsWith(base, 'file:') ? base : undefined;

    return moduleHooks!.resolveRequire(request, parentURL, (specifier) =>
        defaultHookedResolve(parent, specifier),
    );
}

/** `[identity, filename]` of a file URL from the resolve chain, or a built-in identity. */
function hookedTarget(parent: Module, url: string): [string, string] | string {
    const identity = moduleHookedIdentity(identityOf(parent), url);

    if (StringPrototypeStartsWith(identity, 'file:')) {
        return commonjsIdentity(identity);
    }

    if (
        StringPrototypeStartsWith(identity, 'node:') ||
        StringPrototypeStartsWith(identity, 'tuki:')
    ) {
        return identity;
    }

    throw codedError(
        ErrorConstructor,
        'ERR_UNSUPPORTED_RESOLVE_REQUEST',
        `require() cannot load ${url}, which is not a file or built-in module`,
    );
}

function requireWithHooks(parent: Module, request: string) {
    const resolution = resolveWithHooks(parent, request);
    const target = hookedTarget(parent, resolution.url);

    if (typeof target === 'string') {
        // Node runs load hooks for built-ins too, then loads the built-in itself.
        moduleHooks!.loadRequire(resolution.url, resolution.format ?? 'builtin');

        return loadBuiltin(target);
    }

    return requireResolved(parent, target, undefined, resolution);
}

/** The filename that `require.resolve()` returns for a hooked resolution. */
function resolveFilenameWithHooks(module: Module, request: string): string {
    const resolution = resolveWithHooks(module, request);
    const target = hookedTarget(module, resolution.url);

    if (typeof target !== 'string') {
        return target[1];
    }

    const name = StringPrototypeStartsWith(target, 'node:')
        ? StringPrototypeSlice(target, 5)
        : target;

    return isBuiltinModule(name) ? name : target;
}

/** Load a resolved module. `key` caches the resolution unless a hook produced it. */
function requireResolved(
    parent: Module,
    resolved: [string, string],
    key: string | undefined,
    hooked?: HookedResolution,
) {
    const identity = resolved[0];
    const filename = resolved[1];

    if (!StringPrototypeStartsWith(identity, 'file:')) {
        return loadBuiltin(identity);
    }

    const cached = cache[filename];

    if (cached !== undefined) {
        if (key !== undefined) {
            MapPrototypeSet(resolutions, key, resolved);
        }

        updateChildren(parent, cached, true);

        // A module that is still loading exposes its partial exports, as in Node.
        return cached.exports;
    }

    const module = new Module(filename, parent);

    loadModule(module, identity, filename, hooked);

    if (key !== undefined) {
        MapPrototypeSet(resolutions, key, resolved);
    }

    return module.exports;
}

function findExtension(filename: string): string {
    const slash = StringPrototypeLastIndexOf(filename, '/');
    const backslash = StringPrototypeLastIndexOf(filename, '\\');
    const start = (slash > backslash ? slash : backslash) + 1;
    for (let i = start + 1; i < filename.length; i++) {
        if (filename[i] !== '.') continue;
        const suffix = StringPrototypeSlice(filename, i);
        if (ObjectPrototypeHasOwnProperty(Module._extensions, suffix)) return suffix;
    }
    return '.js';
}

/**
 * `hooked` is the resolution from module hooks. `skipLoadHooks` is set when an import
 * already ran the load hooks for this CommonJS module.
 */
function loadModule(
    module: Module,
    identity: string,
    filename: string,
    hooked?: HookedResolution,
    skipLoadHooks = false,
): void {
    WeakMapPrototypeSet(identities, module, identity);
    module.filename = filename;
    module.paths = commonjsLookupPaths(dirname(filename));

    const handler = Module._extensions[findExtension(filename)];
    if (typeof handler !== 'function') {
        throw new TypeErrorConstructor('CommonJS extension handler must be a function');
    }
    if (handler === defaultExtension) {
        loadDefault(module, identity, filename, hooked, skipLoadHooks);
        return;
    }

    cache[filename] = module;
    let threw = true;
    try {
        ReflectApply(handler, Module._extensions, [module, filename]);
        module.loaded = true;
        threw = false;
    } finally {
        if (threw) {
            delete cache[filename];
            removeChild(WeakMapPrototypeGet(parents, module), module);
        }
    }
}

function defaultExtension(module: Module, filename: string): void {
    loadDefault(module, identityOf(module), filename);
}

function loadWithHooks(identity: string, hooked: HookedResolution | undefined) {
    // Like Node, JSON that an import already parsed is shared without loading it again.
    const imported = commonjsImportedJson(identity);

    if (imported !== undefined) {
        return imported;
    }

    const url = hooked?.url ?? identity;
    const format = hooked?.format ?? moduleFormat(identity, false);
    const result = moduleHooks!.loadRequire(url, format);

    return commonjsLoadSource(identity, result.format ?? format, result.source);
}

function loadDefault(
    module: Module,
    identity: string,
    filename: string,
    hooked?: HookedResolution,
    skipLoadHooks = false,
): void {
    // Native addons have no source for load hooks to replace.
    const descriptor =
        moduleHooks !== undefined &&
        !skipLoadHooks &&
        usesModuleHooks(module) &&
        findExtension(filename) !== '.node'
            ? loadWithHooks(identity, hooked)
            : commonjsLoad(identity);

    if (descriptor.kind === 'esm') {
        const parent = WeakMapPrototypeGet(parents, module);
        const from = parent ? identityOf(parent) : identity;
        const namespace = commonjsRequireModule(identity, from);

        module.exports = ObjectPrototypeHasOwnProperty(namespace, 'module.exports')
            ? namespace['module.exports']
            : namespace;
        module.loaded = true;
        cache[filename] = module;

        return;
    }

    // Caching before execution lets circular requires observe partial exports.
    cache[filename] = module;

    let threw = true;

    try {
        if (descriptor.kind === 'json') {
            module.exports = descriptor.value;
        } else {
            const require = makeRequire(module);

            ReflectApply(descriptor.wrapper, module.exports, [
                module.exports,
                require,
                module,
                filename,
                dirname(filename),
            ]);
        }

        threw = false;
    } finally {
        if (threw) {
            delete cache[filename];
            removeChild(WeakMapPrototypeGet(parents, module), module);
        }
    }

    module.loaded = true;
}

function resolveFilename(request: string, module: Module | null | undefined, options) {
    if (isBuiltinModule(request)) {
        return request;
    }

    const paths = options?.paths;

    if (paths === undefined) {
        return resolveFrom(identityOf(module), request, module)[1];
    }

    if (!ArrayIsArray(paths)) {
        throw codedError(
            TypeErrorConstructor,
            'ERR_INVALID_ARG_VALUE',
            "The property 'options.paths' must be an Array.",
        );
    }

    for (let index = 0; index < paths.length; index++) {
        const path = paths[index];

        validateString(path, `options.paths[${index}]`);

        const base = commonjsIdentity(`${path}/`)[0];

        try {
            return resolveNative(base, request)[1];
        } catch (error) {
            if (error?.code !== 'MODULE_NOT_FOUND') {
                throw error;
            }
        }
    }

    throw notFound(request, module);
}

function originalResolveFilename(
    request: string,
    parent: Module | null | undefined,
    _isMain?: boolean,
    options?: { paths?: string[] },
): string {
    validateString(request, 'request');

    return resolveFilename(request, parent, options);
}

function originalLoad(request: string, parent: Module | null | undefined, _isMain?: boolean) {
    validateString(request, 'request');

    return requireModule(parent ?? new Module('', null), request);
}

function lookupPaths(request: string, module: Module): string[] | null {
    if (isBuiltinModule(request)) {
        return null;
    }

    const relative =
        request === '.' ||
        request === '..' ||
        StringPrototypeStartsWith(request, './') ||
        StringPrototypeStartsWith(request, '../');

    if (relative) {
        return [dirname(module.filename ?? '.')];
    }

    return ArrayPrototypeSlice(module.paths);
}

function makeRequire(module: Module) {
    const require = function require(id: string) {
        return module.require(id);
    };

    function resolve(request: string, options?: { paths?: string[] }) {
        validateString(request, 'request');

        // Like Node, hooks run for require.resolve() but not for Module._resolveFilename().
        if (moduleHooks !== undefined && options?.paths === undefined && usesModuleHooks(module)) {
            return resolveFilenameWithHooks(module, request);
        }

        return resolveFilename(request, module, options);
    }

    function paths(request: string) {
        validateString(request, 'request');

        return lookupPaths(request, module);
    }

    resolve.paths = paths;
    require.resolve = resolve;
    require.main = mainModule;
    require.cache = cache;
    require.extensions = Module._extensions;

    return require;
}

/** Run a CommonJS entrypoint. Its module becomes `require.main`. */
export function runMain(identity: string, filename: string): void {
    const module = new Module('.', null);

    mainModule = module;
    loadModule(module, identity, filename);
}

/** Execute or reuse a CommonJS module for an ESM import. Returns exports, then named values. */
export function importCommonJs(identity: string, filename: string, names: string[]) {
    let module = cache[filename];

    if (module === undefined) {
        module = new Module(filename, undefined);
        loadModule(module, identity, filename, undefined, true);
    } else if (!module.loaded) {
        throw codedError(
            ErrorConstructor,
            'ERR_REQUIRE_CYCLE_MODULE',
            `Cannot import CommonJS Module ${filename} in a cycle.`,
        );
    }

    const exports = module.exports;
    const values = [exports];
    const isObject =
        exports !== null && (typeof exports === 'object' || typeof exports === 'function');

    for (let index = 0; index < names.length; index++) {
        const name = names[index];
        let value = undefined;

        if (isObject && ObjectPrototypeHasOwnProperty(exports, name)) {
            try {
                value = exports[name];
            } catch {
                // Node leaves a named export undefined when its getter throws.
            }
        }

        ArrayPrototypePush(values, value);
    }

    return values;
}

/** The module-local `require` available inside ES modules. */
export function moduleRequire(identity: string, filename: string) {
    const module = new Module(filename, undefined);

    WeakMapPrototypeSet(identities, module, identity);
    module.filename = filename;
    module.paths = commonjsLookupPaths(dirname(filename));

    return makeRequire(module);
}

/** Exports of a loaded CommonJS cache entry, used to share JSON values with ESM. */
export function cachedExports(filename: string) {
    const module = cache[filename];

    return module?.loaded ? module.exports : undefined;
}

export function createRequire(filename: string | URL) {
    let input: unknown = filename;

    if (input !== null && typeof input === 'object' && typeof (input as URL).href === 'string') {
        input = (input as URL).href;
    }

    if (
        typeof input !== 'string' ||
        !(StringPrototypeStartsWith(input, 'file:') || isAbsolutePath(input))
    ) {
        throw codedError(
            TypeErrorConstructor,
            'ERR_INVALID_ARG_VALUE',
            "The argument 'filename' must be a file URL object, file URL string, " +
                `or absolute path string. ${describe(filename)}`,
        );
    }

    const resolved = commonjsIdentity(input);

    return moduleRequire(resolved[0], resolved[1]);
}

function nodeModulePaths(from: string): string[] {
    validateString(from, 'from');

    return commonjsLookupPaths(from);
}

// Tuki compiles CommonJS with its own wrapper, so replacing these has no effect.
function wrap(script: string): string {
    return Module.wrapper[0] + script + Module.wrapper[1];
}

/** Run `filename`, an absolute path, as the main module, as `Module.runMain()` does. */
export function runMainFile(filename: string): void {
    const resolved = commonjsIdentity(filename);

    runMain(resolved[0], resolved[1]);
}

export function isBuiltin(moduleName: string): boolean {
    return isBuiltinModule(moduleName);
}

export const builtinModules: readonly string[] = ObjectFreeze(listBuiltinModules());

Module.builtinModules = builtinModules;
Module.createRequire = createRequire;
Module.isBuiltin = isBuiltin;
Module.Module = Module;
Module._cache = cache;
extensions['.js'] = defaultExtension;
extensions['.json'] = defaultExtension;
extensions['.node'] = defaultExtension;
Module._extensions = extensions;
Module._load = originalLoad;
Module._resolveFilename = originalResolveFilename;
Module._nodeModulePaths = nodeModulePaths;
Module.wrapper = ['(function (exports, require, module, __filename, __dirname) { ', '\n});'];
Module.wrap = wrap;

export { Module };
