declare module 'tuki:core/ops' {
    export function getAsyncContext(): object | undefined;
    export function uncurryThis<T extends Function>(
        target: T,
    ): (receiver: unknown, ...args: any[]) => any;
    export function setAsyncContext(context: object | undefined): void;
    export function enqueueMicrotask(callback: () => void): void;

    export function commonjsResolve(base: string, specifier: string): [string, string];
    export function commonjsResolveExtensions(
        base: string,
        specifier: string,
        extensions: string[],
    ): [string, string];
    export function commonjsCompile(identity: string, source: string): Function;

    export type CommonJsDescriptor =
        | { kind: 'commonjs'; wrapper: Function }
        | { kind: 'json'; value: unknown }
        | { kind: 'esm' };

    export function commonjsLoad(identity: string): CommonJsDescriptor;
    export function commonjsImportedJson(identity: string): CommonJsDescriptor | undefined;
    export function commonjsLoadSource(
        identity: string,
        format: string | undefined,
        source: string,
    ): CommonJsDescriptor;

    /** Install the `module.registerHooks()` dispatcher, or remove it with `undefined`. */
    export function registerModuleHooks(dispatcher: object | undefined): void;
    /** The default resolve step of an import: `[url, format]`. */
    export function moduleDefaultResolve(
        parentURL: string,
        specifier: string,
    ): [string, string | undefined];
    export function moduleFormat(identity: string, detect: boolean): string | undefined;
    export function moduleHookedIdentity(base: string, url: string): string;
    export function commonjsRequireModule(identity: string, parent: string): object;
    export function commonjsBuiltin(name: string): Record<string, unknown>;
    export function commonjsIdentity(input: string): [string, string];
    export function commonjsLookupPaths(directory: string): string[];
    export function stripTypescriptTypes(
        code: string,
        transform: boolean,
        sourceMap: boolean,
        sourceUrl: string,
    ): string[];
    export function builtinModules(): string[];
    export function isBuiltinModule(name: unknown): boolean;

    /** A saved stack frame. Positions are one-based and count UTF-16 code units. */
    export interface StackFrame {
        file: string | null;
        name: string | null;
        line: number | null;
        column: number | null;
        native: boolean;
    }

    export function stackFrames(error: object): StackFrame[] | undefined;
    export function captureStackFrames(constructorOpt: unknown, limit: number): StackFrame[];
    export function mapStackFrames(frames: StackFrame[]): StackFrame[];

    /** `[enabled, nodeModules, generatedCode]`. */
    export function sourceMapSupport(): [boolean, boolean, boolean];
    export function setSourceMapSupport(
        enabled: boolean,
        nodeModules: boolean,
        generatedCode: boolean,
    ): void;
    /** The id of the map recorded for a module URL. It changes when the module is recompiled. */
    export function sourceMapId(url: string): number | undefined;
    export function sourceMapPayload(url: string): [string, number[] | undefined] | undefined;

    /** Give structured serialization the interfaces and the WeakMap of internal slots. */
    export function registerDomException(
        domException: Function,
        quotaExceededError: Function,
        fields: WeakMap<object, object>,
    ): void;

    /** Register the loader that compiles and instantiates imported WebAssembly modules. */
    export function registerWebassemblyLoader(loader: {
        describe(identity: string, filename: string, bytes: Uint8Array): [string[], string[]];
        instantiate(identity: string, namespaces: object, namespace: object): unknown[];
    }): void;
}
