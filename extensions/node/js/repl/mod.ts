import { primordials } from 'tuki:core/primordials';
import { replImport, replPrepare } from 'tuki:node-stream/ops';
import { consoleColorsEnabled } from 'tuki:node/ops';
import { codedError, validateFunction, validateObject, validateString } from 'tuki:node/errors';
import { Interface } from 'node:readline';
import {
    constants,
    createContext as createVmContext,
    runInContext,
    runInThisContext,
} from 'node:vm';
import { builtinModules, createRequire, isBuiltin } from 'node:module';
import { inspect } from 'node:util';
import process from 'node:process';
import { resolve } from 'node:path';

const {
    ArrayPrototypePush,
    ArrayPrototypeShift,
    ArrayPrototypeJoin,
    ArrayPrototypeSort,
    Error,
    ObjectAssign,
    ObjectCreate,
    ObjectDefineProperty,
    ObjectGetOwnPropertyDescriptor,
    ObjectGetOwnPropertyNames,
    ObjectGetPrototypeOf,
    ObjectKeys,
    ObjectPrototypeHasOwnProperty,
    ObjectSetPrototypeOf,
    PromisePrototypeThen,
    PromiseReject,
    ReflectApply,
    ReflectConstruct,
    RegExpPrototypeExec,
    Set,
    SetPrototypeAdd,
    SetPrototypeHas,
    String,
    StringPrototypeSplit,
    StringPrototypeStartsWith,
    StringPrototypeTrim,
    SyntaxError,
    Symbol,
    WeakMap,
    WeakMapPrototypeGet,
    WeakMapPrototypeSet,
    TypeError,
} = primordials;

export const REPL_MODE_SLOPPY = Symbol('repl-sloppy');
export const REPL_MODE_STRICT = Symbol('repl-strict');

const runtimeGlobal = globalThis;
const moduleNamePattern = /^[a-zA-Z_$][\w$]*$/;
let nextServerId = 0;

type EvaluationCallback = (error: unknown, result?: unknown, thrown?: boolean) => void;
type Evaluator = (
    source: string,
    context: any,
    filename: string,
    callback: EvaluationCallback,
) => void;
type Command = {
    help?: string;
    action: (this: REPLServerImpl, argument: string) => void;
};

type ContextValues = {
    value: unknown;
    error: unknown;
    assignValue: boolean;
    assignError: boolean;
};

export class Recoverable extends Error {
    err: unknown;

    constructor(error: unknown) {
        super();
        this.err = error;
    }
}

export function writer(value: unknown): string {
    return inspect(value, writer.options);
}

writer.options = ObjectAssign({}, inspectDefaultOptions());

function inspectDefaultOptions() {
    return ObjectGetOwnPropertyDescriptor(inspect, 'defaultOptions').get();
}

function importModule(
    base: string,
    specifier: unknown,
    options?: any,
    requestedExports?: string[],
): Promise<unknown> {
    try {
        if (typeof specifier === 'symbol') {
            throw new TypeError('Cannot convert a Symbol value to a string');
        }

        const name = String(specifier);

        if (
            options !== undefined &&
            (options === null || (typeof options !== 'object' && typeof options !== 'function'))
        ) {
            throw new TypeError('Import options must be an object');
        }

        const attributes = options?.with;

        if (
            attributes !== undefined &&
            (attributes === null ||
                (typeof attributes !== 'object' && typeof attributes !== 'function'))
        ) {
            throw new TypeError('Import attributes must be an object');
        }

        const keys = attributes === undefined ? [] : ObjectKeys(attributes);
        let kind: string | undefined;

        for (let i = 0; i < keys.length; i++) {
            const value = attributes[keys[i]];

            if (typeof value !== 'string') {
                throw new TypeError('Import attribute values must be strings');
            }

            if (keys[i] === 'type') {
                kind = value;
            }
        }

        const [evaluation, namespace] = replImport(base, name, keys, kind);

        return PromisePrototypeThen(evaluation, () => {
            for (let i = 0; i < (requestedExports?.length ?? 0); i++) {
                if (!ObjectPrototypeHasOwnProperty(namespace, requestedExports[i])) {
                    throw new SyntaxError(
                        `The requested module '${name}' does not provide an export named '${requestedExports[i]}'`,
                    );
                }
            }

            return namespace;
        });
    } catch (error) {
        return PromiseReject(error);
    }
}

function normalizeOptions(
    promptOrOptions?: any,
    stream?: any,
    useGlobal?: boolean,
    ignoreUndefined?: boolean,
): any {
    if (typeof promptOrOptions === 'string') {
        return { prompt: promptOrOptions, stream, useGlobal, ignoreUndefined };
    }

    if (promptOrOptions === undefined) {
        return {};
    }

    validateObject(promptOrOptions, 'options');

    return promptOrOptions;
}

class REPLServerImpl extends Interface {
    context: any;
    commands: Record<string, Command> = ObjectCreate(null);
    useGlobal: boolean;
    useColors: boolean;
    ignoreUndefined: boolean;
    replMode: symbol;
    eval: Evaluator;
    writer: typeof writer;
    inputStream: any;
    outputStream: any;
    lines: string[] = [];
    #initialPrompt: string;
    #buffer = '';
    #queue: string[] = [];
    #busy = false;
    #ending = false;
    #evaluationId = 0;
    #sawSigint = false;
    #serverId = ++nextServerId;
    #importHelper = `__tuki_repl_import_${this.#serverId}`;
    #require: ReturnType<typeof createRequire>;
    #contextValues = new WeakMap<object, ContextValues>();

    constructor(
        promptOrOptions?: any,
        stream?: any,
        useGlobal?: boolean,
        ignoreUndefined?: boolean,
    ) {
        const options = normalizeOptions(promptOrOptions, stream, useGlobal, ignoreUndefined);

        if (options.breakEvalOnSigint && options.eval !== undefined) {
            throw codedError(
                TypeError,
                'ERR_INVALID_REPL_EVAL_CONFIG',
                'Cannot specify both "breakEvalOnSigint" and "eval" for REPL',
            );
        }

        if (options.breakEvalOnSigint) {
            throw codedError(
                Error,
                'ERR_NOT_IMPLEMENTED',
                'REPL evaluation cannot be interrupted because LibJS interrupts are permanent',
            );
        }

        if (options.eval !== undefined) {
            validateFunction(options.eval, 'options.eval');
        }

        if (options.writer !== undefined) {
            validateFunction(options.writer, 'options.writer');
        }

        const input = options.input ?? options.stream ?? process.stdin;
        const output = options.output ?? options.stream ?? process.stdout;

        super({
            input,
            output,
            terminal: options.terminal ?? !!output.isTTY,
            prompt: options.prompt ?? '> ',
            historySize: options.historySize ?? 30,
            completer: options.completer ?? ((line, callback) => this.complete(line, callback)),
        });

        this.inputStream = input;
        this.outputStream = output;
        this.#initialPrompt = this.getPrompt();
        this.useGlobal = !!options.useGlobal;
        this.useColors = options.useColors ?? (this.terminal && consoleColorsEnabled());
        this.ignoreUndefined = !!options.ignoreUndefined;
        this.replMode = options.replMode ?? REPL_MODE_SLOPPY;
        this.eval = options.eval ?? this.#defaultEval;
        this.writer = options.writer;

        if (this.writer === undefined) {
            this.writer = ObjectAssign((value) => inspect(value, this.writer.options), {
                options: ObjectAssign({}, writer.options, { colors: this.useColors }),
            });
        }
        this.context = this.createContext();
        this.#defineCommands();
        this.on('line', (line) => {
            this.#sawSigint = false;
            ArrayPrototypePush(this.#queue, line);
            this.#drain();
        });
        this.on('SIGINT', () => {
            const empty = this.line === '' && this.#buffer === '' && !this.#busy;

            if (empty && this.#sawSigint) {
                this.close();
                return;
            }

            this.#sawSigint = empty;
            this.#evaluationId++;
            this.#busy = false;
            this.#queue.length = 0;
            this.clearBufferedCommand();
            this.line = '';
            this.displayPrompt();
        });
        this.on('close', () => {
            this.#evaluationId++;
            this.#queue.length = 0;
            this.emit('exit');
        });
        this.displayPrompt();
    }

    createContext(): any {
        const context = this.useGlobal ? runtimeGlobal : createVmContext(constants.DONT_CONTEXTIFY);
        const require = createRequire(resolve(process.cwd(), 'repl'));
        const module = new (require('node:module'))(resolve(process.cwd(), 'repl'));

        module.filename = resolve(process.cwd(), 'repl');
        module.paths = require.resolve.paths('__repl__');
        this.#require = require;
        context.require = require;
        context.module = module;
        context.exports = module.exports;

        if (!this.useGlobal) {
            const names = ObjectGetOwnPropertyNames(runtimeGlobal);

            for (let i = 0; i < names.length; i++) {
                const name = names[i];

                if (!(name in context) && name !== 'global' && name !== 'globalThis') {
                    const descriptor = ObjectGetOwnPropertyDescriptor(runtimeGlobal, name);

                    ObjectDefineProperty(context, name, descriptor);
                }
            }

            context.global = context;
            if (isBuiltin('node:console')) {
                context.console = new (require('node:console').Console)(this.output, this.output);
            }
        }

        // Bind module resolution to this session's working directory. The native
        // loader still applies userland access checks and shares canonical records.
        const filename = resolve(process.cwd(), 'repl');

        ObjectDefineProperty(context, this.#importHelper, {
            configurable: true,
            value: (specifier, options, exports) =>
                importModule(filename, specifier, options, exports),
        });

        if (!this.useGlobal) {
            for (let i = 0; i < builtinModules.length; i++) {
                const name = builtinModules[i];

                if (RegExpPrototypeExec(moduleNamePattern, name) === null || name in context) {
                    continue;
                }

                ObjectDefineProperty(context, name, {
                    configurable: true,
                    get() {
                        const value = require(name);

                        ObjectDefineProperty(context, name, {
                            configurable: true,
                            enumerable: false,
                            writable: true,
                            value,
                        });

                        return value;
                    },
                    set(value) {
                        ObjectDefineProperty(context, name, {
                            configurable: true,
                            writable: true,
                            value,
                        });
                    },
                });
            }
        }

        const values: ContextValues = {
            value: undefined,
            error: undefined,
            assignValue: true,
            assignError: true,
        };

        WeakMapPrototypeSet(this.#contextValues, context, values);
        ObjectDefineProperty(context, '_', {
            configurable: true,
            get: () => values.value,
            set: (value) => {
                values.value = value;
                values.assignValue = false;
            },
        });
        ObjectDefineProperty(context, '_error', {
            configurable: true,
            get: () => values.error,
            set: (value) => {
                values.error = value;
                values.assignError = false;
            },
        });

        return context;
    }

    resetContext(): void {
        this.context = this.createContext();
        this.lines.length = 0;
        this.clearBufferedCommand();
        this.emit('reset', this.context);
    }

    #defaultEval: Evaluator = (source, context, filename, callback) => {
        let result;
        let asynchronous;

        try {
            const prepared = replPrepare(source, this.#importHelper);

            if (prepared[2]) {
                callback(new Recoverable(new SyntaxError('Unexpected end of input')));
                return;
            }

            asynchronous = prepared[1];
            const code =
                (this.replMode === REPL_MODE_STRICT ? '"use strict";\n' : '') + prepared[0];

            result = this.useGlobal
                ? runInThisContext(code, { filename })
                : runInContext(code, context, { filename });
        } catch (error) {
            callback(error, undefined, true);
            return;
        }

        if (asynchronous) {
            PromisePrototypeThen(
                result,
                (wrapped) => callback(null, wrapped?.value),
                (error) => callback(error, undefined, true),
            );
        } else {
            callback(null, result);
        }
    };

    #drain(): void {
        if (this.#busy || this.closed) {
            return;
        }

        // Synchronous evaluators can complete inline. Loop instead of recursing
        // when one input chunk contains many commands.
        while (this.#queue.length !== 0 && !this.#busy && !this.closed) {
            this.#evaluateLine(ArrayPrototypeShift(this.#queue));
        }

        if (this.#ending && !this.#busy && !this.closed) {
            super.close();
        }
    }

    #evaluateLine(line: string): void {
        if (StringPrototypeStartsWith(line, '.')) {
            const command = RegExpPrototypeExec(/^\.([a-zA-Z][^\s]*)\s*(.*)$/, line);

            if (command) {
                const definition = this.commands[command[1]];

                if (definition) {
                    ReflectApply(definition.action, this, [command[2]]);
                } else {
                    this.output.write('Invalid REPL keyword\n');
                    this.displayPrompt();
                }

                return;
            }
        }

        if (
            this.eval === this.#defaultEval &&
            StringPrototypeTrim(line) === '' &&
            this.#buffer === ''
        ) {
            this.displayPrompt();
            return;
        }

        ArrayPrototypePush(this.lines, line);
        const source = this.#buffer + line + '\n';
        const evaluationId = ++this.#evaluationId;
        let synchronous = true;
        let completed = false;

        this.#busy = true;
        const values = WeakMapPrototypeGet(this.#contextValues, this.context);
        const callback: EvaluationCallback = (error, result, thrown = false) => {
            if (completed || this.closed || evaluationId !== this.#evaluationId) {
                return;
            }

            completed = true;
            this.#busy = false;

            if (error instanceof Recoverable) {
                this.#buffer = source;
            } else {
                this.#buffer = '';

                try {
                    if (error || thrown) {
                        this.#writeError(error, values);
                    } else {
                        if (values?.assignValue) {
                            values.value = result;
                        }

                        if (result !== undefined || !this.ignoreUndefined) {
                            this.output.write(this.writer(result) + '\n');
                        }
                    }
                } catch (error) {
                    this.#writeError(error, values);
                }
            }

            this.displayPrompt();

            if (!synchronous) {
                this.#drain();
            }
        };

        try {
            ReflectApply(this.eval, this, [source, this.context, 'REPL' + evaluationId, callback]);
        } catch (error) {
            callback(error, undefined, true);
        }

        synchronous = false;
    }

    #writeError(error: unknown, values?: ContextValues): void {
        if (values?.assignError) {
            values.error = error;
        }

        this.output.write('Uncaught ' + inspect(error, { colors: this.useColors }) + '\n');
    }

    displayPrompt(preserveCursor = false): void {
        const continuation = this.terminal ? '... ' : '| ';

        super.setPrompt(this.#buffer === '' ? this.#initialPrompt : continuation);
        this.prompt(preserveCursor);
    }

    setPrompt(prompt: string): void {
        this.#initialPrompt = prompt;
        super.setPrompt(prompt);
    }

    clearBufferedCommand(): void {
        this.#buffer = '';
    }

    defineCommand(keyword: string, command: Command | Command['action']): void {
        validateString(keyword, 'keyword');
        const definition = typeof command === 'function' ? { action: command } : command;

        validateObject(definition, 'cmd');
        validateFunction(definition.action, 'cmd.action');

        if (definition.help !== undefined) {
            validateString(definition.help, 'cmd.help');
        }

        this.commands[keyword] = definition;
    }

    complete(line: string, callback: (error: unknown, result: [string[], string]) => void): void {
        const match = RegExpPrototypeExec(/(?:^|[^\w$])([a-zA-Z_$][\w$]*(?:\.[\w$]*)*)$/, line);
        const partial = match?.[1] ?? '';
        const parts = StringPrototypeSplit(partial, '.');
        let object = this.context;
        let prefix = '';

        // Never invoke getters during completion.
        for (let i = 0; i < parts.length - 1; i++) {
            let owner = object;
            let descriptor;

            while (owner !== null && descriptor === undefined) {
                descriptor = ObjectGetOwnPropertyDescriptor(owner, parts[i]);
                owner = ObjectGetPrototypeOf(owner);
            }

            if (!descriptor || !('value' in descriptor) || descriptor.value == null) {
                callback(null, [[], partial]);
                return;
            }

            object = descriptor.value;
            prefix += parts[i] + '.';
        }

        const matches: string[] = [];
        const seen = new Set();

        while (object != null) {
            const names = ObjectGetOwnPropertyNames(object);

            for (let i = 0; i < names.length; i++) {
                const name = prefix + names[i];

                if (StringPrototypeStartsWith(name, partial) && !SetPrototypeHas(seen, name)) {
                    SetPrototypeAdd(seen, name);
                    ArrayPrototypePush(matches, name);
                }
            }

            object = ObjectGetPrototypeOf(object);
        }

        callback(null, [ArrayPrototypeSort(matches), partial]);
    }

    setupHistory(path: string, callback: (error: unknown, server?: this) => void): void {
        validateString(path, 'historyPath');
        validateFunction(callback, 'callback');
        const fs = this.#require('node:fs');

        try {
            let contents = '';

            try {
                contents = fs.readFileSync(path, 'utf8');
            } catch (error) {
                if (error.code !== 'ENOENT') {
                    throw error;
                }
            }

            // Create the file now so permission and path errors reach this callback.
            fs.writeFileSync(path, contents, { mode: 0o600 });

            this.history = StringPrototypeSplit(contents, /\r?\n/);

            if (this.history[this.history.length - 1] === '') {
                this.history.length--;
            }

            if (this.history.length > this.historySize) {
                this.history.length = this.historySize;
            }

            const save = () => {
                try {
                    fs.writeFileSync(path, ArrayPrototypeJoin(this.history, '\n') + '\n');
                } catch (error) {
                    this.emit('error', error);
                }
            };

            this.on('history', save);
            this.once('exit', () => {
                this.removeListener('history', save);
                save();
            });
            callback(null, this);
        } catch (error) {
            callback(error);
        }
    }

    close(): void {
        // readline receives EOF while an awaited command may still be running.
        // Finish that command and the already received lines before emitting exit.
        if (this.#busy && this.input.readableEnded) {
            this.#ending = true;
            return;
        }

        super.close();
    }

    #defineCommands(): void {
        this.defineCommand('break', {
            help: 'Cancel the current expression',
            action() {
                this.clearBufferedCommand();
                this.displayPrompt();
            },
        });
        this.defineCommand('clear', {
            help: 'Reset the context',
            action() {
                this.clearBufferedCommand();

                if (!this.useGlobal) {
                    this.output.write('Clearing context...\n');
                    this.resetContext();
                }

                this.displayPrompt();
            },
        });
        this.defineCommand('exit', {
            help: 'Exit the REPL',
            action() {
                this.close();
            },
        });
        this.defineCommand('help', {
            help: 'Print this help message',
            action() {
                const names = ArrayPrototypeSort(ObjectKeys(this.commands));

                for (let i = 0; i < names.length; i++) {
                    const name = names[i];

                    this.output.write('.' + name + '\t' + (this.commands[name].help ?? '') + '\n');
                }

                this.displayPrompt();
            },
        });
        this.defineCommand('save', {
            help: 'Save the session to a file',
            action(path) {
                try {
                    this.#require('node:fs').writeFileSync(
                        path,
                        ArrayPrototypeJoin(this.lines, '\n') + '\n',
                    );
                    this.output.write('Session saved to: ' + path + '\n');
                } catch (error) {
                    this.output.write('Failed to save: ' + String(error.message) + '\n');
                }

                this.displayPrompt();
            },
        });
        this.defineCommand('load', {
            help: 'Load JavaScript or TypeScript from a file',
            action(path) {
                try {
                    const source = this.#require('node:fs').readFileSync(path, 'utf8');

                    // Prepend in source order so pasted commands already in the
                    // queue run after the loaded file.
                    const lines = StringPrototypeSplit(source, /\r?\n/);

                    if (lines[lines.length - 1] === '') {
                        lines.length--;
                    }

                    this.#queue = [...lines, ...this.#queue];
                } catch (error) {
                    this.output.write('Failed to load: ' + String(error.message) + '\n');
                }

                this.displayPrompt();
            },
        });
    }
}

// Node permits REPLServer(options) as well as new REPLServer(options).
export function REPLServer(...arguments_: any[]): REPLServerImpl {
    return ReflectConstruct(REPLServerImpl, arguments_, new.target ?? REPLServer);
}

ObjectSetPrototypeOf(REPLServer, Interface);
REPLServer.prototype = REPLServerImpl.prototype;
ObjectDefineProperty(REPLServerImpl.prototype, 'constructor', { value: REPLServer });

export function start(...arguments_: any[]): REPLServerImpl {
    return ReflectApply(REPLServer, undefined, arguments_);
}

export { builtinModules };
export const _builtinLibs = builtinModules;

export default {
    start,
    REPLServer,
    Recoverable,
    writer,
    REPL_MODE_SLOPPY,
    REPL_MODE_STRICT,
    builtinModules,
    _builtinLibs,
};
