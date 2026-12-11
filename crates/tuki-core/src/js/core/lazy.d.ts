declare module 'tuki:core/lazy' {
    /**
     * Returns a getter that loads and evaluates a built-in module on first call.
     * Only private built-ins can import this module.
     */
    export function lazyModule<T extends object = Record<string, unknown>>(
        specifier: string,
    ): () => T;
}
