// Node exports its internal JSStreamSocket here, which adapts a JavaScript stream to the
// native socket interface. Tuki sockets have no native stream handle to adapt.
import { emitWarning } from 'tuki:node/process-core';
import { codedError } from 'tuki:node/errors';
import { primordials } from 'tuki:core/primordials';

const { Error } = primordials;

emitWarning('The _stream_wrap module is deprecated.', 'DeprecationWarning', 'DEP0125');

export default class JSStreamSocket {
    constructor() {
        throw codedError(Error, 'ERR_NOT_IMPLEMENTED', 'JSStreamSocket is not implemented');
    }
}
