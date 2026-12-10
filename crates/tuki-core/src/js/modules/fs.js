import { readFileSync as op_readFileSync, writeFileSync as op_writeFileSync, readFileAsync, writeFileAsync } from 'tuki:core/ops';
import { primordials } from 'tuki:core/primordials';

const { PromisePrototypeThen, TypeError } = primordials;

function validateCallback(callback) {
    if (typeof callback !== 'function') {
        throw new TypeError('Callback must be a function');
    }
}

export function readFile(path, callback) {
    validateCallback(callback);

    PromisePrototypeThen(readFileAsync(path, 'utf-8'), (data) => {
        callback(null, data);
    }, (err) => {
        callback(err, null);
    });
}

export function writeFile(path, data, callback) {
    validateCallback(callback);

    PromisePrototypeThen(writeFileAsync(path, data, 'utf-8'), () => {
        callback(null);
    }, (err) => {
        callback(err);
    });
}

export function readFileSync(path, options) {
    const encoding = typeof options === 'string' ? options : (options?.encoding || 'utf-8');

    return op_readFileSync(path, encoding);
}

export function writeFileSync(path, data, options) {
    const encoding = typeof options === 'string' ? options : options?.encoding || 'utf-8';

    return op_writeFileSync(path, data, encoding);
}
