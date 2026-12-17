// META: {"runtimes":["tuki"]}
// Node's own BlockList calls the replaced intrinsics, so this checks only Tuki.
import { BlockList, SocketAddress } from 'node:net';
import { test, assertStrictEquals as equal } from '../../harness/mod.mjs';

test('BlockList and SocketAddress ignore mutated intrinsics', () => {
    const list = new BlockList();
    const changes = [
        [Array, 'isArray'],
        [Array.prototype, 'map'],
        [Array.prototype, 'push'],
        [Array.prototype, 'unshift'],
        [Array.prototype, Symbol.iterator],
        [String.prototype, 'split'],
        [String.prototype, 'slice'],
        [String.prototype, 'toLowerCase'],
        [String.prototype, 'includes'],
        [RegExp.prototype, 'exec'],
        [BigInt.prototype, 'toString'],
        [Number.prototype, 'toString'],
    ];
    const originals = changes.map(([object, key]) => object[key]);
    const fail = () => {
        throw new Error('mutable intrinsic called');
    };
    let blocked;
    let parsed;
    try {
        for (let i = 0; i < changes.length; i++) changes[i][0][changes[i][1]] = fail;
        list.addCIDRs(['192.0.2.0/24', '2001:db8::/32']);
        blocked = list.check('::ffff:192.0.2.1', 'ipv6');
        parsed = SocketAddress.parse('[2001:db8::1]:443');
    } finally {
        for (let i = 0; i < changes.length; i++) changes[i][0][changes[i][1]] = originals[i];
    }
    equal(blocked, true);
    equal(parsed.address, '2001:db8::1');
    equal(parsed.port, 443);
});
