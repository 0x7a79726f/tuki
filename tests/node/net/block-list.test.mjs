import net, { BlockList, SocketAddress } from 'node:net';
import { once } from 'node:events';
import { test, assertStrictEquals as equal } from '../../harness/mod.mjs';

test('BlockList is available through named and default exports', () => {
    equal(net.BlockList, BlockList);
    equal(net.SocketAddress, SocketAddress);
    const list = new BlockList();
    equal(BlockList.isBlockList(list), true);
    equal(BlockList.isBlockList({}), false);
    list.addAddress('192.0.2.1');
    list.addRange('198.51.100.2', '198.51.100.5');
    list.addSubnet('2001:db8::', 32, 'ipv6');
    equal(list.check('192.0.2.1'), true);
    equal(list.check('::ffff:192.0.2.1', 'ipv6'), true);
    equal(list.check('198.51.100.5'), true);
    equal(list.check('198.51.100.6'), false);
    equal(list.check('2001:db8:1::1', 'ipv6'), true);
    equal(list.check('2001:db9::1', 'ipv6'), false);
});

test('SocketAddress parses IPv4 and IPv6 endpoints', () => {
    const v4 = SocketAddress.parse('127.0.0.1:8080');
    equal(v4.address, '127.0.0.1');
    equal(v4.family, 'ipv4');
    equal(v4.port, 8080);
    const v6 = SocketAddress.parse('[2001:db8::1]:443');
    equal(v6.address, '2001:db8::1');
    equal(v6.family, 'ipv6');
    equal(v6.port, 443);
    equal(SocketAddress.parse('invalid'), undefined);
});

test('outbound TCP connections reject blocked addresses before connecting', async () => {
    const list = new BlockList();
    list.addAddress('127.0.0.1');
    const socket = net.connect({ host: '127.0.0.1', port: 1, blockList: list });
    const [error] = await once(socket, 'error');
    equal(error.code, 'ERR_IP_BLOCKED');
});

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
