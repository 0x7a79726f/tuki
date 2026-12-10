import { primordials } from 'tuki:core/primordials';
import { bufferFrom, bufferToString, fromBytes, Buffer } from 'tuki:node/buffer';
import { nativeBytes } from 'tuki:encoding/bytes';

const { TypeError, ArrayBufferIsView, ReflectApply } = primordials;
const isEncoding = Buffer.isEncoding;

export function readEncoding(options) {
    let encoding;

    if (typeof options === 'string') encoding = options;
    else if (options == null) return undefined;
    else if (typeof options === 'object') encoding = options.encoding;
    else throw new TypeError('Options must be a string or object');

    if (encoding == null || encoding === '') return undefined;

    if (!isEncoding(encoding)) throw new TypeError(`Unknown encoding: ${encoding}`);

    return encoding;
}

export function readResult(bytes, encoding) {
    return encoding === undefined
        ? fromBytes(bytes)
        : ReflectApply(bufferToString, bytes, [encoding]);
}

export function writeData(data, options) {
    if (typeof data === 'string') return bufferFrom(data, readEncoding(options));

    if (!ArrayBufferIsView(data)) throw new TypeError('Data must be a string or ArrayBuffer view');
    // Validate encoding options even when binary data needs no transcoding.
    readEncoding(options);

    return nativeBytes(data);
}

export function validateCallback(callback) {
    if (typeof callback !== 'function') throw new TypeError('Callback must be a function');
}
