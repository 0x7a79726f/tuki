import { readFileSync as op_readFileSync, writeFileSync as op_writeFileSync } from 'tuki:core/ops';

export function readFileSync(path, options) {
    const encoding = typeof options === 'string' ? options : (options?.encoding || 'utf-8');

    return op_readFileSync(path, encoding);
}

export function writeFileSync(path, data, options) {
    const encoding = typeof options === 'string' ? options : options?.encoding || 'utf-8';

    return op_writeFileSync(path, data, encoding);
}