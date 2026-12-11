import './dependency.mjs';

globalThis.asyncRan = true;

await Promise.resolve();

export const value = 'async';
