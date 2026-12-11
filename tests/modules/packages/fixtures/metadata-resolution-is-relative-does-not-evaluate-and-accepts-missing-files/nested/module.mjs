export const url = import.meta.url;
export const missing = import.meta.resolve('./absent.mjs');
export const directory = import.meta.resolve('./directory');
export const trailing = import.meta.resolve('./directory/');
export const dependency = import.meta.resolve('metadata');
export const builtin = import.meta.resolve('buffer');
