// Error stacks from the frames LibJS saves when an error is created. Default stacks are
// source mapped and hide the CommonJS loader. `Error.prepareStackTrace` hooks receive
// unmapped CallSites for every frame, including the loader's.
import { captureStackFrames, mapStackFrames, stackFrames, type StackFrame } from 'tuki:core/ops';
import { primordials } from 'tuki:core/primordials';

const {
    Error: NativeError,
    TypeError,
    WeakMap,
    ArrayPrototypeMap,
    ObjectDefineProperty,
    ObjectIsExtensible,
    ReflectApply,
    WeakMapPrototypeDelete,
    WeakMapPrototypeGet,
    WeakMapPrototypeHas,
    WeakMapPrototypeSet,
} = primordials;

const LOADER_MODULE = 'tuki:core/commonjs';

const siteFrames = new WeakMap<CallSite, StackFrame>();
const capturedFrames = new WeakMap<object, StackFrame[]>();
const formattedStacks = new WeakMap<object, unknown>();

let formatting = false;

class CallSite {
    constructor(frame: StackFrame) {
        WeakMapPrototypeSet(siteFrames, this, frame);
    }

    getFileName(): string | null {
        return frameOf(this).file;
    }

    getFunctionName(): string | null {
        return frameOf(this).name;
    }

    getLineNumber(): number | null {
        return frameOf(this).line;
    }

    getColumnNumber(): number | null {
        return frameOf(this).column;
    }

    isNative(): boolean {
        return frameOf(this).native;
    }

    // LibJS saves function names and source ranges, not eval origins or
    // receiver objects. Return the same unavailable-metadata values as
    // ordinary strict-mode V8 frames instead of inventing stack information.
    isEval(): boolean {
        frameOf(this);
        return false;
    }

    getEvalOrigin(): string | undefined {
        frameOf(this);
        return undefined;
    }

    getThis(): unknown {
        frameOf(this);
        return undefined;
    }

    getTypeName(): string | null {
        frameOf(this);
        return null;
    }

    getMethodName(): string | null {
        frameOf(this);
        return null;
    }

    getFunction(): Function | undefined {
        frameOf(this);
        return undefined;
    }

    // Frames have no receiver, so they count as top-level like V8 frames whose receiver
    // is undefined.
    isToplevel(): boolean {
        frameOf(this);
        return true;
    }

    isConstructor(): boolean {
        frameOf(this);
        return false;
    }

    isAsync(): boolean {
        frameOf(this);
        return false;
    }

    isPromiseAll(): boolean {
        frameOf(this);
        return false;
    }

    getPromiseIndex(): number | null {
        frameOf(this);
        return null;
    }

    getEnclosingLineNumber(): number | null {
        frameOf(this);
        return null;
    }

    getEnclosingColumnNumber(): number | null {
        frameOf(this);
        return null;
    }

    getScriptHash(): string {
        frameOf(this);
        return '';
    }

    getScriptNameOrSourceURL(): string | null {
        return frameOf(this).file;
    }

    toString(): string {
        return describe(frameOf(this));
    }
}

function frameOf(site: CallSite): StackFrame {
    if (!WeakMapPrototypeHas(siteFrames, site)) {
        throw new TypeError('Receiver is not a CallSite');
    }

    return WeakMapPrototypeGet(siteFrames, site);
}

function describe(frame: StackFrame): string {
    if (frame.native) {
        return `${frame.name ?? '<anonymous>'} (native)`;
    }

    let location = frame.file ?? '<anonymous>';

    if (frame.line !== null && frame.column !== null) {
        location = `${location}:${frame.line}:${frame.column}`;
    }

    return frame.name === null ? location : `${frame.name} (${location})`;
}

// The loader calls each module wrapper through a native function, so a native frame
// called by the loader is hidden too. Only registered built-ins have `tuki:` identities,
// so user code cannot hide its own frames this way.
function formatDefault(frames: StackFrame[]): string {
    const mapped = mapStackFrames(frames);
    let output = '';

    for (let index = 0; index < frames.length; index++) {
        const frame = frames[index];
        const caller = frames[index + 1];
        const hidden =
            frame.file === LOADER_MODULE || (frame.native && caller?.file === LOADER_MODULE);

        if (!hidden) {
            output += `    at ${describe(mapped[index])}\n`;
        }
    }

    return output;
}

function format(error: object, frames: StackFrame[]): unknown {
    const hook = NativeError.prepareStackTrace;

    // A hook that reads another stack while formatting gets the default format there.
    if (typeof hook !== 'function' || formatting) {
        return formatDefault(frames);
    }

    const sites = ArrayPrototypeMap(frames, (frame: StackFrame) => new CallSite(frame));

    formatting = true;

    try {
        return ReflectApply(hook, NativeError, [error, sites]);
    } finally {
        formatting = false;
    }
}

function stackOf(target: object, frames: StackFrame[] | undefined): unknown {
    if (WeakMapPrototypeHas(formattedStacks, target)) {
        return WeakMapPrototypeGet(formattedStacks, target);
    }

    if (frames === undefined) {
        return undefined;
    }

    const stack = format(target, frames);

    WeakMapPrototypeSet(formattedStacks, target, stack);

    return stack;
}

function defineStack(target: object, value: unknown): void {
    ObjectDefineProperty(target, 'stack', {
        value,
        writable: true,
        enumerable: false,
        configurable: true,
    });
}

ObjectDefineProperty(NativeError.prototype, 'stack', {
    configurable: true,
    enumerable: false,
    get() {
        if (this === null || (typeof this !== 'object' && typeof this !== 'function')) {
            return undefined;
        }

        return stackOf(this, stackFrames(this));
    },
    set(value) {
        if (this === null || (typeof this !== 'object' && typeof this !== 'function')) {
            throw new TypeError('Error.prototype.stack setter called on a non-object');
        }

        defineStack(this, value);
    },
});

function capturedStack(this: object): unknown {
    return stackOf(this, WeakMapPrototypeGet(capturedFrames, this));
}

function setCapturedStack(this: object, value: unknown): void {
    defineStack(this, value);
}

ObjectDefineProperty(NativeError, 'captureStackTrace', {
    value: function captureStackTrace(target: unknown, constructorOpt?: unknown): void {
        if (target === null || (typeof target !== 'object' && typeof target !== 'function')) {
            throw new TypeError('Invalid argument');
        }

        if (!ObjectIsExtensible(target)) {
            throw new TypeError('Cannot define property stack, object is not extensible');
        }

        const limit = NativeError.stackTraceLimit;

        if (typeof limit !== 'number') {
            defineStack(target, undefined);
            return;
        }

        const frames = captureStackFrames(constructorOpt, limit);

        WeakMapPrototypeSet(capturedFrames, target, frames);
        WeakMapPrototypeDelete(formattedStacks, target);
        ObjectDefineProperty(target, 'stack', {
            get: capturedStack,
            set: setCapturedStack,
            enumerable: false,
            configurable: true,
        });
    },
    writable: true,
    enumerable: false,
    configurable: true,
});
