import { readFileAsync, writeFileAsync } from 'tuki:fs/ops';
import { primordials } from 'tuki:core/primordials';
import { readEncoding, readResult, writeData } from 'tuki:fs/helpers';

const { PromisePrototypeThen, PromiseReject } = primordials;

export function readFile(path, options) {
    try {
        const encoding = readEncoding(options);

        return PromisePrototypeThen(readFileAsync(path), (bytes) => readResult(bytes, encoding));
    } catch (error) {
        return PromiseReject(error);
    }
}

export function writeFile(path, data, options) {
    try {
        return writeFileAsync(path, writeData(data, options));
    } catch (error) {
        return PromiseReject(error);
    }
}
