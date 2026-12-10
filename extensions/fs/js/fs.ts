import {
    readFileSync as opReadFileSync,
    writeFileSync as opWriteFileSync,
    readFileAsync,
    writeFileAsync,
} from 'tuki:fs/ops';
import { primordials } from 'tuki:core/primordials';
import { readEncoding, readResult, writeData, validateCallback } from 'tuki:fs/helpers';

const { PromisePrototypeThen } = primordials;

export function readFile(path, options, callback) {
    if (typeof options === 'function') {
        callback = options;
        options = undefined;
    }
    validateCallback(callback);

    const encoding = readEncoding(options);

    PromisePrototypeThen(
        readFileAsync(path),
        (bytes) => {
            callback(null, readResult(bytes, encoding));
        },
        (error) => {
            callback(error);
        },
    );
}

export function writeFile(path, data, options, callback) {
    if (typeof options === 'function') {
        callback = options;
        options = undefined;
    }
    validateCallback(callback);

    const bytes = writeData(data, options);

    PromisePrototypeThen(
        writeFileAsync(path, bytes),
        () => {
            callback(null);
        },
        (error) => {
            callback(error);
        },
    );
}

export function readFileSync(path, options) {
    const encoding = readEncoding(options);

    return readResult(opReadFileSync(path), encoding);
}

export function writeFileSync(path, data, options) {
    return opWriteFileSync(path, writeData(data, options));
}
