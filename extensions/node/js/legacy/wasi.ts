// Tuki has no WASI host implementation. The module exists so that imports resolve and
// feature checks can fail with a clear error.
import { primordials } from 'tuki:core/primordials';
import { codedError } from 'tuki:node/errors';

const { Error } = primordials;

export class WASI {
    constructor(_options?: unknown) {
        throw codedError(Error, 'ERR_NOT_IMPLEMENTED', 'WASI is not implemented');
    }
}

export default { WASI };
