globalThis.asyncSideEffect = true;

await Promise.resolve();

export const value = 'async';
