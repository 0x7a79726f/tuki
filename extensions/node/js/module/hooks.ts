// Synchronous module customization hooks, as `module.registerHooks()` defines them in
// Node. The chains run here. The core module loader calls the dispatcher only while a
// hook is registered, so loading without hooks has no extra work.
import { setModuleHooks, type ModuleHooksDispatcher } from 'tuki:core/commonjs';
import { commonjsBuiltin, moduleDefaultResolve, moduleFormat } from 'tuki:core/ops';
import { primordials } from 'tuki:core/primordials';
import { TextDecoder } from 'tuki:encoding/mod';
import { codedError, validateFunction } from 'tuki:node/errors';

const {
    TypeError,
    ArrayBufferByteLength,
    ArrayBufferIsView,
    ArrayPrototypeIndexOf,
    ArrayPrototypePush,
    ArrayPrototypeSlice,
    ArrayPrototypeSplice,
    ObjectAssign,
    ObjectFreeze,
    SharedArrayBufferByteLength,
    StringPrototypeStartsWith,
} = primordials;

type Context = Record<string, unknown>;
type Next = (value: string, context?: Context) => any;
type Hook = (value: string, context: Context, next: Next) => any;

const resolveHooks: ModuleHooks[] = [];
const loadHooks: ModuleHooks[] = [];

// The same conditions Node reports. Tuki's resolver does not change its lookups when
// a hook passes other conditions to the next step.
const importConditions = ['node', 'import', 'module-sync', 'node-addons'];
const requireConditions = ['require', 'node', 'node-addons', 'module-sync'];

const textFormats = [
    undefined,
    'module',
    'commonjs',
    'json',
    'module-typescript',
    'commonjs-typescript',
    'typescript',
];

let decoder: InstanceType<typeof TextDecoder> | undefined;

function fs(): typeof import('node:fs') {
    return commonjsBuiltin('node:fs').default as typeof import('node:fs');
}

function url(): typeof import('node:url') {
    return commonjsBuiltin('node:url').default as typeof import('node:url');
}

function isAnyArrayBuffer(value: unknown): boolean {
    try {
        ArrayBufferByteLength(value);
        return true;
    } catch {
        // Not an ArrayBuffer. It may still be a SharedArrayBuffer.
    }

    if (SharedArrayBufferByteLength === undefined) {
        return false;
    }

    try {
        SharedArrayBufferByteLength(value);
        return true;
    } catch {
        return false;
    }
}

function invalidReturnPropertyValue(input: string, name: string, prop: string, value: any) {
    const constructorName = value?.constructor?.name;
    const type = constructorName ? `instance of ${constructorName}` : `type ${typeof value}`;

    return codedError(
        TypeError,
        'ERR_INVALID_RETURN_PROPERTY_VALUE',
        `Expected ${input} to be returned for the "${prop}" from the "${name}" hook but got ${type}.`,
    );
}

export class ModuleHooks {
    declare readonly resolve: Hook | undefined;
    declare readonly load: Hook | undefined;

    constructor(resolve: Hook | undefined, load: Hook | undefined) {
        (this as any).resolve = resolve;
        (this as any).load = load;

        if (resolve) {
            ArrayPrototypePush(resolveHooks, this);
        }

        if (load) {
            ArrayPrototypePush(loadHooks, this);
        }

        ObjectFreeze(this);
        updateDispatcher();
    }

    deregister(): void {
        for (const hooks of [resolveHooks, loadHooks]) {
            const index = ArrayPrototypeIndexOf(hooks, this);

            if (index !== -1) {
                ArrayPrototypeSplice(hooks, index, 1);
            }
        }

        updateDispatcher();
    }
}

export function registerHooks(hooks: any): ModuleHooks {
    const { resolve, load } = hooks;

    if (resolve) {
        validateFunction(resolve, 'hooks.resolve');
    }

    if (load) {
        validateFunction(load, 'hooks.load');
    }

    return new ModuleHooks(resolve, load);
}

/**
 * Chain `hooks`, the last registered running first, ending with `defaultStep`. A hook
 * that returns without calling `next` must set `shortCircuit`.
 */
function buildHooks(
    hooks: ModuleHooks[],
    name: 'resolve' | 'load',
    defaultStep: Hook | ((value: string, context: Context) => any),
    validate: (value: string, context: Context, result: any) => any,
    mergedContext: Context,
): Next {
    let lastRunIndex = hooks.length;

    function wrapHook(index: number, hook: Hook, next?: Next): Next {
        return function nextStep(value: string, context?: Context) {
            lastRunIndex = index;

            if (context && context !== mergedContext) {
                ObjectAssign(mergedContext, context);
            }

            const result = hook(value, mergedContext, next!);

            if (lastRunIndex > 0 && lastRunIndex === index && !result?.shortCircuit) {
                throw invalidReturnPropertyValue(
                    'true',
                    name,
                    'shortCircuit',
                    result?.shortCircuit,
                );
            }

            return validate(value, mergedContext, result);
        };
    }

    const chain = [wrapHook(0, defaultStep as Hook)];

    for (let index = 0; index < hooks.length; index++) {
        ArrayPrototypePush(chain, wrapHook(index + 1, hooks[index][name]!, chain[index]));
    }

    return chain[chain.length - 1];
}

function validateResolve(_specifier: string, _context: Context, result: any) {
    const { url, format, importAttributes } = result ?? {};

    if (typeof url !== 'string') {
        throw invalidReturnPropertyValue('a URL string', 'resolve', 'url', url);
    }

    if (format && typeof format !== 'string') {
        throw invalidReturnPropertyValue('a string', 'resolve', 'format', format);
    }

    if (importAttributes && typeof importAttributes !== 'object') {
        throw invalidReturnPropertyValue(
            'an object',
            'resolve',
            'importAttributes',
            importAttributes,
        );
    }

    return { __proto__: null, url, format, importAttributes };
}

function validateSourceStrict(url: string, result: any): void {
    const { source, format } = result;

    if (
        !StringPrototypeStartsWith(url, 'node:') &&
        typeof source !== 'string' &&
        !isAnyArrayBuffer(source) &&
        !ArrayBufferIsView(source) &&
        format !== 'addon'
    ) {
        throw invalidReturnPropertyValue(
            'a string, an ArrayBuffer, or a TypedArray',
            'load',
            'source',
            source,
        );
    }
}

function validateFormat(result: any): void {
    const { format } = result;

    if (typeof format !== 'string' && format !== undefined) {
        throw invalidReturnPropertyValue('a string', 'load', 'format', format);
    }
}

// require() accepts only sources it can compile.
function validateLoadStrict(url: string, _context: Context, result: any) {
    validateSourceStrict(url, result ?? {});
    validateFormat(result);

    return result;
}

// Imports also accept a missing CommonJS source, which then loads from the file.
function validateLoadSloppy(url: string, _context: Context, result: any) {
    if (!(result?.format === 'commonjs' && result.source == null)) {
        validateSourceStrict(url, result ?? {});
    }

    validateFormat(result);

    return result;
}

function resolveWithHooks(
    specifier: string,
    context: Context,
    defaultResolve: (specifier: string, context: Context) => any,
) {
    if (resolveHooks.length === 0) {
        return defaultResolve(specifier, context);
    }

    return buildHooks(
        resolveHooks,
        'resolve',
        defaultResolve,
        validateResolve,
        context,
    )(specifier, context);
}

function loadWithHooks(
    url: string,
    context: Context,
    defaultLoad: (url: string, context: Context) => any,
    validate: (url: string, context: Context, result: any) => any,
) {
    const result =
        loadHooks.length === 0
            ? defaultLoad(url, context)
            : buildHooks(loadHooks, 'load', defaultLoad, validate, context)(url, context);
    const { source, format } = result;

    // The loader compiles text, so binary sources of text formats are decoded as UTF-8.
    if (
        (isAnyArrayBuffer(source) || ArrayBufferIsView(source)) &&
        ArrayPrototypeIndexOf(textFormats, format) !== -1
    ) {
        decoder ??= new TextDecoder();
        result.source = decoder.decode(source);
    }

    return result;
}

function readFile(fileURL: string, encoding?: 'utf8') {
    if (!StringPrototypeStartsWith(fileURL, 'file:')) {
        throw codedError(
            TypeError,
            'ERR_UNSUPPORTED_ESM_URL_SCHEME',
            `Only URLs with a scheme in: file and node are supported by the default loader. Received ${fileURL}`,
        );
    }

    return fs().readFileSync(url().fileURLToPath(fileURL), encoding);
}

function defaultImportResolve(specifier: string, context: Context) {
    const parentURL = context.parentURL;
    const result = moduleDefaultResolve(
        typeof parentURL === 'string' ? parentURL : 'tuki:main',
        specifier,
    );

    return { url: result[0], format: result[1] };
}

// Node's default ESM load returns the file's bytes as a Buffer.
function defaultImportLoad(url: string, context: Context) {
    if (StringPrototypeStartsWith(url, 'node:')) {
        return { format: 'builtin', responseURL: url, source: null };
    }

    const format = (context.format as string | undefined) ?? moduleFormat(url, true);

    return { format, responseURL: url, source: readFile(url) };
}

function defaultRequireLoad(url: string, context: Context) {
    const format = context.format as string | undefined;

    if (format === 'builtin' || StringPrototypeStartsWith(url, 'node:')) {
        return { source: null, format };
    }

    // The format stays as resolved. Detection waits until the whole chain has run.
    return { source: readFile(url, 'utf8'), format };
}

// Load results that carry no format keep the format the loader expected.
function loadResult(result: any, format: string | undefined) {
    return { format: result.format ?? format, source: result.source };
}

const dispatcher: ModuleHooksDispatcher & {
    resolveImport(specifier: string, parentURL: string | undefined, importAttributes: object): any;
    loadImport(url: string, format: string | undefined, importAttributes: object): any;
} = {
    resolveImport(specifier, parentURL, importAttributes) {
        const context = {
            parentURL,
            importAttributes,
            conditions: ArrayPrototypeSlice(importConditions),
        };

        return resolveWithHooks(specifier, context, defaultImportResolve);
    },

    loadImport(url, format, importAttributes) {
        const context = {
            format,
            importAttributes,
            conditions: ArrayPrototypeSlice(importConditions),
        };
        const result = loadWithHooks(url, context, defaultImportLoad, validateLoadSloppy);

        // A missing CommonJS source loads from the file, as Node's CommonJS loader does.
        if (result.format === 'commonjs' && result.source == null) {
            return { format: 'commonjs', source: readFile(url, 'utf8') };
        }

        return loadResult(result, format);
    },

    resolveRequire(specifier, parentURL, defaultResolve) {
        const context = {
            parentURL,
            importAttributes: undefined,
            conditions: ArrayPrototypeSlice(requireConditions),
        };

        return resolveWithHooks(specifier, context, (specifier) => defaultResolve(specifier));
    },

    loadRequire(url, format) {
        const context = {
            format,
            importAttributes: undefined,
            conditions: ArrayPrototypeSlice(requireConditions),
        };
        const result = loadWithHooks(url, context, defaultRequireLoad, validateLoadStrict);

        return loadResult(result, format);
    },
};

function updateDispatcher(): void {
    const active = resolveHooks.length > 0 || loadHooks.length > 0;

    setModuleHooks(active ? dispatcher : undefined);
}
