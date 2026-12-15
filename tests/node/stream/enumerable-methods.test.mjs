import { Readable, Writable, Duplex } from 'node:stream';
import { IncomingMessage, OutgoingMessage } from 'node:http';
import { Socket } from 'node:net';
import { test, assertStrictEquals as equal } from '../../harness/mod.mjs';

function forInKeys(object) {
    const keys = [];
    for (const key in object) keys.push(key);
    return keys;
}

function includesAll(keys, expected) {
    return expected.filter((key) => !keys.includes(key)).join();
}

test('for...in lists stream methods as it does in Node', () => {
    const readable = forInKeys(new Readable({ read() {} }));
    const writable = forInKeys(new Writable());
    const duplex = forInKeys(new Duplex());

    equal(includesAll(readable, ['read', 'push', 'on', 'pipe', 'resume', 'destroy']), '');
    equal(includesAll(writable, ['write', 'end', 'cork', 'uncork', 'destroy']), '');
    equal(includesAll(duplex, ['read', 'push', 'write', 'end']), '');
});

test('HTTP and net prototypes expose their methods to Object.keys', () => {
    equal(includesAll(Object.keys(IncomingMessage.prototype), ['_read', 'setTimeout']), '');
    equal(includesAll(Object.keys(OutgoingMessage.prototype), ['setHeader', 'getHeader']), '');
    equal(includesAll(Object.keys(Socket.prototype), ['connect', 'setNoDelay', 'ref']), '');
});

test('copying a Readable with for...in moves its buffered data to another stream', async () => {
    // The pattern Next.js uses to replace a consumed request body with a buffered copy.
    const target = new Readable({ read() {} });
    const buffered = new Readable({ read() {} });
    buffered.push('copied body');
    buffered.push(null);

    for (const key in buffered) {
        const value = buffered[key];
        target[key] = typeof value === 'function' ? value.bind(target) : value;
    }
    let text = '';
    for await (const chunk of target) text += chunk;

    equal(text, 'copied body');
});
