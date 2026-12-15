// Node's reporters transform the event stream of its test runner. Tuki's node:test prints
// spec output directly and has no event stream, so the reporters cannot run.
import { primordials } from 'tuki:core/primordials';
import { codedError } from 'tuki:node/errors';

const { Error } = primordials;

function unsupported(): never {
    throw codedError(Error, 'ERR_NOT_IMPLEMENTED', 'node:test reporters are not implemented');
}

export function dot(_source: unknown): never {
    return unsupported();
}

export function junit(_source: unknown): never {
    return unsupported();
}

export function spec(_options?: unknown): never {
    return unsupported();
}

export function tap(_source: unknown): never {
    return unsupported();
}

export function lcov(_source: unknown): never {
    return unsupported();
}

export default { dot, junit, spec, tap, lcov };
