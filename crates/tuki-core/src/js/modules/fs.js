import { readFileSync as op_readFileSync, writeFileSync as op_writeFileSync, readFileAsync, writeFileAsync } from 'tuki:core/ops';

export function readFile(path, callback) {
    readFileAsync(path, 'utf-8').then((data) => {
        callback(null, data);
    }, (err) => {
        callback(err, null);
    });
}

export function writeFile(path, data, callback) {
    writeFileAsync(path, data, 'utf-8').then(() => {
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