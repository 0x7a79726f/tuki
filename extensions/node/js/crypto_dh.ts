// Finite-field Diffie-Hellman is not implemented. The constructors and functions exist
// so packages that reference them while loading still load, and throw ERR_NOT_IMPLEMENTED.
import { primordials } from 'tuki:core/primordials';
import { codedError } from 'tuki:node/errors';

const { Error } = primordials;

function notImplemented(name: string): never {
    throw codedError(Error, 'ERR_NOT_IMPLEMENTED', `crypto.${name} is not implemented`);
}

export class DiffieHellman {
    constructor() {
        notImplemented('DiffieHellman');
    }
}

export class DiffieHellmanGroup {
    constructor() {
        notImplemented('DiffieHellmanGroup');
    }
}

export function createDiffieHellman(
    _sizeOrKey: unknown,
    _keyEncoding?: unknown,
    _generator?: unknown,
    _genEncoding?: unknown,
): never {
    return notImplemented('createDiffieHellman');
}

export function createDiffieHellmanGroup(_name: unknown): never {
    return notImplemented('createDiffieHellmanGroup');
}

export function getDiffieHellman(_name: unknown): never {
    return notImplemented('getDiffieHellman');
}
