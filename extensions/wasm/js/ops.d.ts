declare module 'tuki:wasm/ops' {
    export function wasmSetErrorFactory(factory: (kind: string, message: string) => Error): void;
    export function wasmRegisterShared(
        modules: WeakMap<object, unknown>,
        entities: WeakMap<object, unknown>,
        wrap: (kind: string, handle: unknown) => object,
    ): void;
    export function wasmCompile(source: Uint8Array): unknown;
    export function wasmCompileAsync(source: Uint8Array): Promise<unknown>;
    export function wasmValidate(source: Uint8Array): boolean;
    export function wasmModuleImports(module: unknown): string[][];
    export function wasmModuleExports(module: unknown): string[][];
    export function wasmCustomSections(module: unknown, name: string): ArrayBuffer[];
    export function wasmInstantiate(module: unknown, imports: unknown[]): unknown;
    export function wasmInstanceExports(instance: unknown): [string, string, unknown][];
    export function wasmFunctionLength(func: unknown): number;
    export function wasmInvoke(func: unknown, args: unknown[]): any;
    export function wasmMemoryNew(
        initial: number,
        maximum: number | undefined,
        shared: boolean,
    ): unknown;
    export function wasmMemoryBuffer(memory: unknown): ArrayBuffer;
    export function wasmMemoryGrow(memory: unknown, delta: number): number;
    export function wasmGlobalNew(type: string, mutable: boolean, value: unknown): unknown;
    export function wasmGlobalGet(global: unknown): any;
    export function wasmGlobalSet(global: unknown, value: unknown): void;
    export function wasmTableNew(
        type: string,
        initial: number,
        maximum: number | undefined,
        value: unknown,
    ): unknown;
    export function wasmTableLength(table: unknown): number;
    export function wasmTableGet(table: unknown, index: number): unknown;
    export function wasmTableSet(table: unknown, index: number, value: unknown): void;
    export function wasmTableGrow(table: unknown, delta: number, value: unknown): number;
}
