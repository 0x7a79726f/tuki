// META: {"runtimes":["tuki"]}
import { test, assertStrictEquals as equal } from '../../harness/mod.mjs';

test('data URL decoding ignores a replaced Math.floor', async () => {
    const floor = Math.floor;
    let response;

    try {
        Math.floor = () => {
            throw new Error('Unexpected Math.floor call');
        };
        response = await fetch('data:text/plain;base64,SGVsbG8=');
    } finally {
        Math.floor = floor;
    }

    equal(await response.text(), 'Hello');
});
