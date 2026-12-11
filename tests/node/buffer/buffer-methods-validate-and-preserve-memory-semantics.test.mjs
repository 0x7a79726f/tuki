// META: {"runtimes":["tuki"]}
import { test, assert, assertStrictEquals as equal } from '../../harness/mod.mjs';
import { Buffer } from 'buffer';

test('buffer methods validate and preserve memory semantics', async () => {
    const bytes = Buffer.from('abcdef');

    equal(bytes.copy(bytes, 1, 0, 5), 5);
    equal(bytes.toString(), 'aabcde');
    equal(Buffer.concat([Buffer.from('ab'), Buffer.from('cd')], 6).toString('hex'), '616263640000');
    equal(Buffer.alloc(5, 'ab').toString(), 'ababa');
    equal(Buffer.from('abcabc').indexOf('bc'), 1);
    equal(Buffer.from('abcabc').lastIndexOf('bc'), 4);
    assert(Buffer.from('abc').equals(Buffer.from('abc')));
    equal(Buffer.compare(Buffer.from('a'), Buffer.from('b')), -1);
    equal(Buffer.from([1, 2, 3, 4]).swap16().toString('hex'), '02010403');
    equal(Buffer.byteLength('💩'), 4);
    equal(Buffer.byteLength('💩', 'utf16le'), 4);

    const target = Buffer.alloc(3);

    equal(target.write('💩'), 0);
    equal(target.toString('hex'), '000000');
    equal(target.write('é'), 2);
    equal(target.toString('hex'), 'c3a900');

    for (const operation of [
        () => Buffer.alloc(-1),
        () => Buffer.alloc('1'),
        () => Buffer.from(1),
        () => Buffer.from(function (a, b) {}),
        () => Buffer.from('a', 'bogus'),
        () => target.fill('a', -1),
        () => target.write('a', -1),
        () => target.swap16(),
    ]) {
        let threw = false;

        try {
            operation();
        } catch {
            threw = true;
        }

        assert(threw);
    }

    equal(JSON.stringify(Buffer.from([0, 255])), '{"type":"Buffer","data":[0,255]}');
});
