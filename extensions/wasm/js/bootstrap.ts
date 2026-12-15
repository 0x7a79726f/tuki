import { primordials } from 'tuki:core/primordials';
import { defineGlobal } from 'tuki:core/bootstrap';
import { registerWebassemblyLoader } from 'tuki:core/ops';
import { nativeBytes } from 'tuki:encoding/bytes';
import {
    wasmSetErrorFactory,
    wasmRegisterShared,
    wasmCompile,
    wasmCompileAsync,
    wasmValidate,
    wasmModuleImports,
    wasmModuleExports,
    wasmCustomSections,
    wasmInstantiate,
    wasmInstanceExports,
    wasmFunctionLength,
    wasmInvoke,
    wasmMemoryNew,
    wasmMemoryBuffer,
    wasmMemoryGrow,
    wasmGlobalNew,
    wasmGlobalGet,
    wasmGlobalSet,
    wasmTableNew,
    wasmTableLength,
    wasmTableGet,
    wasmTableSet,
    wasmTableGrow,
} from 'tuki:wasm/ops';

const {
    Error,
    TypeError,
    WeakMap,
    WeakMapPrototypeGet,
    WeakMapPrototypeSet,
    ObjectCreate,
    ObjectFreeze,
    ObjectDefineProperty,
    String,
    SymbolToStringTag,
    NumberIsFinite,
    MathTrunc,
    ArrayPrototypePush,
    ArrayPrototypeIncludes,
    Map,
    MapPrototypeGet,
    MapPrototypeSet,
    MapPrototypeDelete,
    ObjectAssign,
    StringPrototypeStartsWith,
} = primordials;

class CompileError extends Error {}
class LinkError extends Error {}
class RuntimeError extends Error {}

for (const [ctor, name] of [
    [CompileError, 'CompileError'],
    [LinkError, 'LinkError'],
    [RuntimeError, 'RuntimeError'],
] as const) {
    ObjectDefineProperty(ctor.prototype, 'name', {
        value: name,
        writable: true,
        configurable: true,
    });
    ObjectDefineProperty(ctor.prototype, 'message', {
        value: '',
        writable: true,
        configurable: true,
    });
}
wasmSetErrorFactory((kind: string, message: string) => {
    if (kind === 'CompileError') return new CompileError(message);
    if (kind === 'LinkError') return new LinkError(message);
    return new RuntimeError(message);
});

const modules = new WeakMap<object, unknown>();
const entities = new WeakMap<object, unknown>();
const wrappers = new WeakMap<object, object>();
const instanceExports = new WeakMap<object, object>();
// A live Memory retains its current buffer; the native cache stays weak.
const memoryBuffers = new WeakMap<object, ArrayBuffer>();

function isObject(value: unknown): value is object {
    return value !== null && (typeof value === 'object' || typeof value === 'function');
}
function requireObject(value: unknown, name: string): object {
    if (!isObject(value)) throw new TypeError(name + ' must be an object');
    return value;
}
function sourceBytes(source: unknown): Uint8Array {
    const view = nativeBytes(source);
    // BufferSource copying happens synchronously at the native boundary. A
    // SharedArrayBuffer input must not race compilation on another agent.
    return view;
}
function text(value: unknown): string {
    if (typeof value === 'symbol') throw new TypeError('Cannot convert Symbol to string');
    return String(value);
}
function index(value: unknown, name: string): number {
    // Unary plus, unlike Number(), implements ToNumber (and rejects BigInt).
    const number = +(value as number);
    const integer = MathTrunc(number);
    if (!NumberIsFinite(number) || integer < 0 || number < 0 || integer > 0xffffffff)
        throw new TypeError(name + ' must be an unsigned 32-bit integer');
    return integer;
}
function descriptorLimits(descriptor: any): [number, number | undefined] {
    requireObject(descriptor, 'Descriptor');
    const initial = index(descriptor.initial, 'initial');
    const maximum = descriptor.maximum;
    return [initial, maximum === undefined ? undefined : index(maximum, 'maximum')];
}
function moduleHandle(value: unknown): unknown {
    const handle = isObject(value) ? WeakMapPrototypeGet(modules, value) : undefined;
    if (handle === undefined) throw new TypeError('Expected a WebAssembly.Module');
    return handle;
}
function entityHandle(value: unknown): unknown {
    const handle = isObject(value) ? WeakMapPrototypeGet(entities, value) : undefined;
    if (handle === undefined) throw new TypeError('Invalid WebAssembly receiver');
    return handle;
}
function unwrap(value: unknown): unknown {
    return isObject(value) ? (WeakMapPrototypeGet(entities, value) ?? value) : value;
}
/** The native handle of a `Memory`, `Table`, `Global`, `Instance` or exported function. */
export function nativeHandle(value: unknown): unknown {
    return isObject(value) ? WeakMapPrototypeGet(entities, value) : undefined;
}
function register(wrapper: object, handle: unknown): void {
    WeakMapPrototypeSet(entities, wrapper, handle);
    WeakMapPrototypeSet(wrappers, handle as object, wrapper);
}
function fromModule(handle: unknown): Module {
    const module = ObjectCreate(Module.prototype);
    WeakMapPrototypeSet(modules, module, handle);
    return module;
}

class Module {
    constructor(source: unknown) {
        WeakMapPrototypeSet(modules, this, wasmCompile(sourceBytes(source)));
    }
    static imports(module: unknown) {
        const raw = wasmModuleImports(moduleHandle(module));
        const result = [];
        for (let i = 0; i < raw.length; i++) {
            const entry = raw[i];
            ArrayPrototypePush(result, { module: entry[0], name: entry[1], kind: entry[2] });
        }
        return result;
    }
    static exports(module: unknown) {
        const raw = wasmModuleExports(moduleHandle(module));
        const result = [];
        for (let i = 0; i < raw.length; i++) {
            const entry = raw[i];
            ArrayPrototypePush(result, { name: entry[0], kind: entry[1] });
        }
        return result;
    }
    static customSections(module: unknown, sectionName: unknown): ArrayBuffer[] {
        const handle = moduleHandle(module);
        if (arguments.length < 2) throw new TypeError('Section name is required');
        return wasmCustomSections(handle, text(sectionName));
    }
}

function importValues(handle: unknown, imports: any): unknown[] {
    if (imports !== undefined) requireObject(imports, 'Import object');
    const descriptions = wasmModuleImports(handle);
    if (descriptions.length && imports === undefined)
        throw new TypeError('WebAssembly imports are required');
    const result: unknown[] = [];
    for (let i = 0; i < descriptions.length; i++) {
        const module = descriptions[i][0];
        const name = descriptions[i][1];
        const namespace = imports[module];
        requireObject(namespace, 'Import namespace ' + module);
        ArrayPrototypePush(result, unwrap(namespace[name]));
    }
    return result;
}

function wrapEntity(kind: string, handle: unknown, name = ''): any {
    const cached = WeakMapPrototypeGet(wrappers, handle as object);
    if (cached !== undefined) return cached;
    let result: object;
    switch (kind) {
        case 'function': {
            // Exported WASM functions cannot be used as constructors.
            const exported = (...args: unknown[]) => wasmInvoke(handle, args);
            ObjectDefineProperty(exported, 'length', {
                value: wasmFunctionLength(handle),
                configurable: true,
            });
            ObjectDefineProperty(exported, 'name', { value: name, configurable: true });
            result = exported;
            break;
        }
        case 'memory':
            result = ObjectCreate(Memory.prototype);
            break;
        case 'table':
            result = ObjectCreate(Table.prototype);
            break;
        case 'global':
            result = ObjectCreate(Global.prototype);
            break;
        default:
            throw new LinkError('Unsupported WebAssembly export kind: ' + kind);
    }
    register(result, handle);
    return result;
}

class Instance {
    constructor(module: Module, imports?: object) {
        const compiled = moduleHandle(module);
        const handle = wasmInstantiate(compiled, importValues(compiled, imports));
        register(this, handle);
        const raw = wasmInstanceExports(handle);
        const exports = ObjectCreate(null);
        for (let i = 0; i < raw.length; i++) {
            const entry = raw[i];
            const name = entry[0],
                kind = entry[1],
                entity = entry[2];
            ObjectDefineProperty(exports, name, {
                value: wrapEntity(kind, entity, name),
                writable: false,
                enumerable: true,
                configurable: false,
            });
        }
        WeakMapPrototypeSet(instanceExports, this, ObjectFreeze(exports));
    }
    get exports(): any {
        const value = WeakMapPrototypeGet(instanceExports, this);
        if (value === undefined) throw new TypeError('Invalid WebAssembly.Instance receiver');
        return value;
    }
}

class Memory {
    constructor(descriptor: { initial: number; maximum?: number; shared?: boolean }) {
        const limits = descriptorLimits(descriptor);
        register(this, wasmMemoryNew(limits[0], limits[1], !!descriptor.shared));
    }
    get buffer(): ArrayBuffer {
        const buffer = wasmMemoryBuffer(entityHandle(this));
        WeakMapPrototypeSet(memoryBuffers, this, buffer);
        return buffer;
    }
    grow(delta: number): number {
        return wasmMemoryGrow(entityHandle(this), index(delta, 'delta'));
    }
}

class Global {
    constructor(descriptor: { value: string; mutable?: boolean }, value?: unknown) {
        requireObject(descriptor, 'Global descriptor');
        const mutable = !!descriptor.mutable;
        const type = text(descriptor.value);
        if (value === undefined) value = type === 'i64' ? 0n : 0;
        register(this, wasmGlobalNew(type, mutable, value));
    }
    get value(): any {
        return wasmGlobalGet(entityHandle(this));
    }
    set value(value: unknown) {
        wasmGlobalSet(entityHandle(this), value);
    }
    valueOf(): any {
        return wasmGlobalGet(entityHandle(this));
    }
}

class Table {
    constructor(
        descriptor: { element: string; initial: number; maximum?: number },
        value: unknown = null,
    ) {
        requireObject(descriptor, 'Table descriptor');
        const element = text(descriptor.element);
        const limits = descriptorLimits(descriptor);
        register(this, wasmTableNew(element, limits[0], limits[1], unwrap(value)));
    }
    get length(): number {
        return wasmTableLength(entityHandle(this));
    }
    get(position: number): any {
        const value = wasmTableGet(entityHandle(this), index(position, 'index'));
        return value === null ? null : wrapEntity('function', value);
    }
    set(position: number, value: unknown = null): void {
        wasmTableSet(entityHandle(this), index(position, 'index'), unwrap(value));
    }
    grow(delta: number, value: unknown = null): number {
        return wasmTableGrow(entityHandle(this), index(delta, 'delta'), unwrap(value));
    }
}

async function compile(source: unknown): Promise<Module> {
    return fromModule(await wasmCompileAsync(sourceBytes(source)));
}
function validate(source: unknown): boolean {
    return wasmValidate(sourceBytes(source));
}
async function instantiate(source: unknown, imports?: object): Promise<any> {
    if (isObject(source) && WeakMapPrototypeGet(modules, source) !== undefined) {
        return new Instance(source as Module, imports);
    }
    if (imports !== undefined) requireObject(imports, 'Import object');
    const module = fromModule(await wasmCompileAsync(sourceBytes(source)));
    return { module, instance: new Instance(module, imports) };
}

// Messages to other threads share Module objects and shared Memory objects.
wasmRegisterShared(modules, entities, (kind: string, handle: unknown) =>
    kind === 'module' ? fromModule(handle) : wrapEntity('memory', handle),
);

// WebAssembly files imported as ES modules, following Node's translator. Core declares a
// facade module for each file and calls these to compile and instantiate it.
interface Imported {
    module: Module;
    globalImports: { module: string; name: string }[];
    exports: { name: string; kind: string }[];
}
const importedModules = new Map<string, Imported>();
// The exports of the instance behind each facade namespace, so that a module can import
// another one's globals as WebAssembly.Global objects instead of their values.
const importedInstances = new WeakMap<object, Record<string, unknown>>();

function isReservedName(name: string): boolean {
    return StringPrototypeStartsWith(name, 'wasm:') || StringPrototypeStartsWith(name, 'wasm-js:');
}

function describeImported(
    identity: string,
    filename: string,
    bytes: Uint8Array,
): [string[], string[]] {
    let module: Module;
    try {
        module = new Module(bytes);
    } catch (error) {
        if (error instanceof Error) error.message = `${filename}: ${error.message}`;
        throw error;
    }

    const moduleNames: string[] = [];
    const globalImports: { module: string; name: string }[] = [];
    for (const entry of Module.imports(module)) {
        // Prefixes the ESM integration reserves.
        if (StringPrototypeStartsWith(entry.module, 'wasm-js:'))
            throw new LinkError(`Invalid Wasm import "${entry.module}" in ${identity}`);
        if (isReservedName(entry.name))
            throw new LinkError(`Invalid Wasm import name "${entry.name}" in ${identity}`);
        if (entry.kind === 'global')
            ArrayPrototypePush(globalImports, { module: entry.module, name: entry.name });
        if (!ArrayPrototypeIncludes(moduleNames, entry.module))
            ArrayPrototypePush(moduleNames, entry.module);
    }

    const exports = Module.exports(module);
    const exportNames: string[] = [];
    for (const entry of exports) {
        if (isReservedName(entry.name))
            throw new LinkError(`Invalid Wasm export name "${entry.name}" in ${identity}`);
        ArrayPrototypePush(exportNames, entry.name);
    }

    MapPrototypeSet(importedModules, identity, { module, globalImports, exports });
    return [moduleNames, exportNames];
}

function instantiateImported(
    identity: string,
    namespaces: Record<string, object>,
    namespace: object,
) {
    const imported = MapPrototypeGet(importedModules, identity) as Imported;
    MapPrototypeDelete(importedModules, identity);

    const importObject: Record<string, object> = { __proto__: null } as any;
    for (const name in namespaces) {
        const source = namespaces[name];
        const instance = WeakMapPrototypeGet(importedInstances, source);
        if (instance === undefined) {
            importObject[name] = source;
            continue;
        }
        const wrapped: Record<string, unknown> = ObjectAssign({ __proto__: null }, source);
        for (const entry of imported.globalImports) {
            if (entry.module === name) wrapped[entry.name] = instance[entry.name];
        }
        importObject[name] = wrapped;
    }

    // In a cycle, a module that has not been instantiated yet leaves its exports in their
    // temporal dead zone, and reading them here throws a ReferenceError, as in Node.
    const { exports } = new Instance(imported.module, importObject);
    WeakMapPrototypeSet(importedInstances, namespace, exports);

    const values: unknown[] = [];
    for (const entry of imported.exports) {
        let value = exports[entry.name];
        if (entry.kind === 'global') {
            try {
                value = (value as Global).value;
            } catch {
                // A v128 global has no JavaScript value.
                value = undefined;
            }
        }
        ArrayPrototypePush(values, value);
    }
    return values;
}

registerWebassemblyLoader({ describe: describeImported, instantiate: instantiateImported });

const WebAssembly = { compile, validate, instantiate };
for (const [ctor, name] of [
    [Module, 'Module'],
    [Instance, 'Instance'],
    [Memory, 'Memory'],
    [Global, 'Global'],
    [Table, 'Table'],
    [CompileError, 'CompileError'],
    [LinkError, 'LinkError'],
    [RuntimeError, 'RuntimeError'],
] as const) {
    ObjectDefineProperty(WebAssembly, name, { value: ctor, writable: true, configurable: true });
    if (ctor !== CompileError && ctor !== LinkError && ctor !== RuntimeError)
        ObjectDefineProperty(ctor.prototype, SymbolToStringTag, {
            value: 'WebAssembly.' + name,
            configurable: true,
        });
}
ObjectDefineProperty(WebAssembly, SymbolToStringTag, { value: 'WebAssembly', configurable: true });
defineGlobal('WebAssembly', WebAssembly);
