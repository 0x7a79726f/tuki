import fs from 'node:fs/promises';
import { isDeepStrictEqual } from 'node:util';
import { pathToFileURL } from 'node:url';
import { root } from './runtimes.mjs';

const expectations = JSON.parse(
    await fs.readFile(new URL('../libjs-expectations.json', import.meta.url), 'utf8'),
);

export function failureSnapshot(result, temporary) {
    const normalize = (value) => {
        if (typeof value === 'string') {
            return value
                .replaceAll(pathToFileURL(temporary).href, 'file://<fixture>')
                .replaceAll(pathToFileURL(root).href, 'file://<repository>/')
                .replaceAll('\r\n', '\n');
        }
        if (Array.isArray(value)) return value.map(normalize);
        if (value && typeof value === 'object') {
            return Object.fromEntries(
                Object.entries(value)
                    .filter(([, entry]) => entry !== undefined)
                    .map(([key, entry]) => [key, normalize(entry)]),
            );
        }
        return value;
    };

    return normalize({
        failure: result.failure,
        output: result.output,
        ...(result.records ? { records: result.records } : {}),
    });
}

export function applyExpectation(result, snapshot, expectation) {
    if (!expectation) return result;

    if (!result.failure) {
        return { ...result, status: 'xpass', reason: expectation.reason };
    }
    if (!isDeepStrictEqual(snapshot, expectation.snapshot)) return result;

    return {
        ...result,
        status: 'xfail',
        reason: expectation.reason,
        records: result.records?.map((record) => ({
            ...record,
            status: record.status === 'fail' ? 'xfail' : record.status,
            reason: record.status === 'fail' ? expectation.reason : record.reason,
        })),
    };
}

export function libjsExpectation(id) {
    return expectations.cases[id];
}
