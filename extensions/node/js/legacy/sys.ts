// `sys` is the original name of `util`. Node returns the same exports object.
import { emitWarning } from 'tuki:node/process-core';
import util from 'node:util';

emitWarning('sys is deprecated. Use util instead.', 'DeprecationWarning', 'DEP0025');

export * from 'node:util';
export default util;
