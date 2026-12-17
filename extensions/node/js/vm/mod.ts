import { primordials } from 'tuki:core/primordials';
import { vmCreateContext, vmValidateScript, vmRunScript, vmCompileFunction } from 'tuki:node/ops';
import { codedError, invalidArgType, outOfRange } from 'tuki:node/errors';

const {
    WeakMap,
    WeakMapPrototypeGet,
    WeakMapPrototypeSet,
    WeakMapPrototypeHas,
    ObjectGetOwnPropertyDescriptor,
    ObjectDefineProperty,
    ObjectCreate,
    ObjectFreeze,
    ObjectIsExtensible,
    ObjectIs,
    ReflectOwnKeys,
    ReflectDeleteProperty,
    Map,
    MapPrototypeGet,
    MapPrototypeSet,
    ArrayIsArray,
    NumberIsInteger,
    String,
    Symbol,
    Error,
} = primordials;

const DONT_CONTEXTIFY = Symbol('vm_context_no_contextify');
export const constants = ObjectFreeze({ DONT_CONTEXTIFY });

type RecordState = {
    handle: unknown;
    global: object;
    sandbox: object;
    direct: boolean;
    baseline: PropertyKey[];
    tracked: PropertyKey[];
    snapshots: Map<PropertyKey, PropertyDescriptor | undefined>;
    depth: number;
};
const contexts = new WeakMap<object, RecordState>();

function unsupported(option: string): never {
    throw codedError(Error, 'ERR_NOT_IMPLEMENTED', 'node:vm does not support ' + option + ' yet');
}
function object(value: unknown, name: string): object {
    if (typeof value !== 'object' || value === null)
        throw invalidArgType(name, 'of type object', value);
    return value;
}
function options(value: any, filename = false): any {
    if (value === undefined) return ObjectCreate(null);
    if (filename && typeof value === 'string') return { filename: value };
    return object(value, 'options');
}
function string(value: unknown, name: string): string {
    if (typeof value !== 'string') throw invalidArgType(name, 'of type string', value);
    return value;
}
function flag(value: any, name: string): void {
    if (value !== undefined && typeof value !== 'boolean')
        throw invalidArgType(name, 'of type boolean', value);
}
function offset(value: unknown, name: string): number {
    if (value === undefined) return 0;
    if (typeof value !== 'number') throw invalidArgType(name, 'of type number', value);
    if (!NumberIsInteger(value) || value < 0 || value > 1000000)
        throw outOfRange(name, 'a non-negative integer <= 1000000', value);
    return value;
}
function compileOptions(value: any, filename: string) {
    const o = options(value, true);
    if (o.importModuleDynamically !== undefined) unsupported('importModuleDynamically');
    if (o.cachedData !== undefined || o.produceCachedData === true) unsupported('cachedData');
    flag(o.produceCachedData, 'options.produceCachedData');
    return {
        filename: o.filename === undefined ? filename : string(o.filename, 'options.filename'),
        line: offset(o.lineOffset, 'options.lineOffset'),
        column: offset(o.columnOffset, 'options.columnOffset'),
    };
}
function runOptions(value: any): void {
    const o = options(value, true);
    if (o.timeout !== undefined) {
        if (typeof o.timeout !== 'number')
            throw invalidArgType('options.timeout', 'of type number', o.timeout);
        if (!NumberIsInteger(o.timeout) || o.timeout < 1 || o.timeout > 0xffffffff)
            throw outOfRange('options.timeout', '>= 1 and <= 4294967295', o.timeout);
        unsupported('timeout (LibJS interruption is permanent)');
    }
    flag(o.breakOnSigint, 'options.breakOnSigint');
    flag(o.displayErrors, 'options.displayErrors');
    if (o.breakOnSigint) unsupported('breakOnSigint');
}
function contextOptions(value: any): void {
    const o = options(value);
    if (o.name !== undefined) string(o.name, 'options.name');
    if (o.origin !== undefined) string(o.origin, 'options.origin');
    if (o.importModuleDynamically !== undefined) unsupported('importModuleDynamically');
    if (o.microtaskMode !== undefined) unsupported('microtaskMode');
    if (o.codeGeneration !== undefined) {
        const generation: any = object(o.codeGeneration, 'options.codeGeneration');
        flag(generation.strings, 'options.codeGeneration.strings');
        flag(generation.wasm, 'options.codeGeneration.wasm');
        if (generation.strings === false || generation.wasm === false)
            unsupported('codeGeneration restrictions');
    }
}
function contains(keys: PropertyKey[], key: PropertyKey): boolean {
    for (let i = 0; i < keys.length; i++) if (keys[i] === key) return true;
    return false;
}
function remember(record: RecordState, key: PropertyKey): void {
    if (!contains(record.tracked, key)) record.tracked[record.tracked.length] = key;
}

// LibJS creates its own intrinsic-backed global. Synchronize own property
// descriptors at execution boundaries without exposing unmodified intrinsics
// on the supplied sandbox. Objects themselves are shared, not serialized.
function sameDescriptor(
    a: PropertyDescriptor | undefined,
    b: PropertyDescriptor | undefined,
): boolean {
    if (a === undefined || b === undefined) return a === b;
    return (
        a.configurable === b.configurable &&
        a.enumerable === b.enumerable &&
        a.writable === b.writable &&
        ObjectIs(a.value, b.value) &&
        a.get === b.get &&
        a.set === b.set
    );
}
function importSandbox(record: RecordState): void {
    if (record.direct) return;
    const keys = ReflectOwnKeys(record.sandbox);
    for (let i = 0; i < keys.length; i++) remember(record, keys[i]);
    for (let i = 0; i < record.tracked.length; i++) {
        const key = record.tracked[i];
        const descriptor = ObjectGetOwnPropertyDescriptor(record.sandbox, key);
        const previous = MapPrototypeGet(record.snapshots, key);
        // Changes performed by functions retained from the realm must not be
        // overwritten by an unchanged sandbox at the next script boundary.
        if (sameDescriptor(descriptor, previous)) continue;
        if (descriptor === undefined) ReflectDeleteProperty(record.global, key);
        else ObjectDefineProperty(record.global, key, descriptor);
        MapPrototypeSet(record.snapshots, key, descriptor);
    }
}
function exportSandbox(record: RecordState): void {
    if (record.direct) return;
    const keys = ReflectOwnKeys(record.global);
    for (let i = 0; i < keys.length; i++) {
        const key = keys[i];
        if (!contains(record.baseline, key)) remember(record, key);
    }
    for (let i = 0; i < record.tracked.length; i++) {
        const key = record.tracked[i];
        const descriptor = ObjectGetOwnPropertyDescriptor(record.global, key);
        if (descriptor === undefined) ReflectDeleteProperty(record.sandbox, key);
        else ObjectDefineProperty(record.sandbox, key, descriptor);
        MapPrototypeSet(record.snapshots, key, descriptor);
    }
}
function getContext(context: any): RecordState {
    if (typeof context !== 'object' || context === null)
        throw invalidArgType('contextifiedObject', 'a vm.Context', context);
    const record = WeakMapPrototypeGet(contexts, context);
    if (record === undefined) throw invalidArgType('contextifiedObject', 'a vm.Context', context);
    return record;
}

export function isContext(context: unknown): boolean {
    object(context, 'object');
    return WeakMapPrototypeHas(contexts, context);
}

export function createContext(contextObject: any = {}, contextOptionsValue?: any): any {
    const direct = contextObject === DONT_CONTEXTIFY;
    if (!direct) {
        object(contextObject, 'contextObject');
        if (WeakMapPrototypeHas(contexts, contextObject)) return contextObject;
        if (!ObjectIsExtensible(contextObject)) unsupported('non-extensible sandbox objects');
    }
    contextOptions(contextOptionsValue);
    const context = vmCreateContext();
    const handle = context[0];
    const global = context[1];
    const sandbox = direct ? global : contextObject;
    const record: RecordState = {
        handle,
        global,
        sandbox,
        direct,
        baseline: direct ? [] : ReflectOwnKeys(global),
        tracked: [],
        snapshots: new Map(),
        depth: 0,
    };
    importSandbox(record);
    WeakMapPrototypeSet(contexts, sandbox, record);
    return sandbox;
}

export class Script {
    #code: string;
    #filename: string;
    #line: number;
    #column: number;
    constructor(code: unknown, opts?: any) {
        this.#code = String(code);
        const config = compileOptions(opts, 'evalmachine.<anonymous>');
        this.#filename = config.filename;
        this.#line = config.line;
        this.#column = config.column;
        vmValidateScript(this.#code, this.#filename, this.#line, this.#column);
    }
    runInContext(context: any, opts?: any): any {
        const record = getContext(context);
        runOptions(opts);
        if (record.depth === 0) importSandbox(record);
        record.depth++;
        try {
            return vmRunScript(record.handle, this.#code, this.#filename, this.#line, this.#column);
        } finally {
            if (--record.depth === 0) exportSandbox(record);
        }
    }
    runInNewContext(contextObject: any = {}, opts?: any): any {
        const o = options(opts);
        runOptions(o);
        const context = createContext(contextObject, {
            name: o.contextName,
            origin: o.contextOrigin,
            codeGeneration: o.contextCodeGeneration,
            microtaskMode: o.microtaskMode,
        });
        return this.runInContext(context, o);
    }
    runInThisContext(opts?: any): any {
        runOptions(opts);
        return vmRunScript(undefined, this.#code, this.#filename, this.#line, this.#column);
    }
    createCachedData(): never {
        return unsupported('createCachedData');
    }
}

export function runInContext(code: unknown, context: any, opts?: any): any {
    runOptions(opts);
    return new Script(code, opts).runInContext(context, opts);
}
export function runInNewContext(code: unknown, contextObject: any = {}, opts?: any): any {
    runOptions(opts);
    return new Script(code, opts).runInNewContext(contextObject, opts);
}
export function runInThisContext(code: unknown, opts?: any): any {
    runOptions(opts);
    return new Script(code, opts).runInThisContext(opts);
}

export function compileFunction(code: string, params: string[] = [], opts?: any): Function {
    string(code, 'code');
    if (!ArrayIsArray(params)) throw invalidArgType('params', 'an Array', params);
    const parameters: string[] = [];
    for (let i = 0; i < params.length; i++) parameters[i] = string(params[i], 'params[' + i + ']');
    const o = options(opts);
    const config = compileOptions(o, '');
    if (o.contextExtensions !== undefined) {
        if (!ArrayIsArray(o.contextExtensions))
            throw invalidArgType('options.contextExtensions', 'an Array', o.contextExtensions);
        if (o.contextExtensions.length !== 0) unsupported('contextExtensions');
    }
    const record = o.parsingContext === undefined ? undefined : getContext(o.parsingContext);
    if (record && record.depth === 0) importSandbox(record);
    return vmCompileFunction(
        record?.handle,
        code,
        parameters,
        config.filename,
        config.line,
        config.column,
    );
}

export default {
    Script,
    createContext,
    isContext,
    runInContext,
    runInNewContext,
    runInThisContext,
    compileFunction,
    constants,
};
