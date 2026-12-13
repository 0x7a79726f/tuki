// Explicit imports expose the same instances as the lazy global process accessors.
import process from 'tuki:node/process-core';

export * from 'tuki:node/process-core';
export const stdin = process.stdin;
export const stdout = process.stdout;
export const stderr = process.stderr;
export default process;
