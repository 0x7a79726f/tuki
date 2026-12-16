import { once } from 'node:events';
import { Worker } from 'node:worker_threads';

import { test, assert, assertStrictEquals as equal } from '../../harness/mod.mjs';

async function hmacKey(extractable) {
    return crypto.subtle.generateKey({ name: 'HMAC', hash: 'SHA-256' }, extractable, [
        'sign',
        'verify',
    ]);
}

test('structuredClone copies a CryptoKey with its key material', async () => {
    const key = await hmacKey(false);
    const data = new TextEncoder().encode('message');

    const copy = structuredClone(key);
    const signature = await crypto.subtle.sign('HMAC', key, data);

    assert(copy instanceof CryptoKey);
    assert(copy !== key);
    equal(copy.type, 'secret');
    equal(copy.extractable, false);
    equal(copy.algorithm.name, 'HMAC');
    equal(copy.algorithm.hash.name, 'SHA-256');
    equal(copy.usages.join(), key.usages.join());
    equal(await crypto.subtle.verify('HMAC', copy, signature, data), true);
});

test('a CryptoKey posted through a message channel stays usable', async () => {
    const key = await hmacKey(true);
    const { port1, port2 } = new MessageChannel();
    const received = new Promise((resolve) => {
        port2.onmessage = (event) => resolve(event.data);
    });

    port1.postMessage(key);
    const copy = await received;
    const original = new Uint8Array(await crypto.subtle.exportKey('raw', key));
    const exported = new Uint8Array(await crypto.subtle.exportKey('raw', copy));

    equal(exported.join(), original.join());
    port1.close();
    port2.close();
});

test('a worker receives a CryptoKey that signs like the original', async () => {
    const key = await hmacKey(false);
    const data = new TextEncoder().encode('message');
    const worker = new Worker(
        `
        import { parentPort, workerData } from 'node:worker_threads';
        const { key, data } = workerData;
        const signature = await crypto.subtle.sign('HMAC', key, data);
        parentPort.postMessage({ extractable: key.extractable, signature });
        `,
        { eval: true, type: 'module', workerData: { key, data } },
    );
    const exited = once(worker, 'exit');
    const [result] = await once(worker, 'message');
    await exited;

    equal(result.extractable, false);
    equal(await crypto.subtle.verify('HMAC', key, result.signature, data), true);
});
