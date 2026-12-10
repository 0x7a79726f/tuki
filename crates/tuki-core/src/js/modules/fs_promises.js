import { readFileAsync, writeFileAsync } from 'tuki:core/ops';

export function readFile(path, options) {
    const encoding = typeof options === 'string' ? options : (options?.encoding || 'utf-8');

    return readFileAsync(path, encoding);
}

export function writeFile(path, data, options) {
    const encoding = typeof options === 'string' ? options : options?.encoding || 'utf-8';

    return writeFileAsync(path, data, encoding);
}