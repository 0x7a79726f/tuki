import { test, assertStrictEquals as equal, assertThrows } from '../../harness/mod.mjs';
import { Buffer } from 'node:buffer';

test('utf8Slice decodes byte ranges of the actual view', () => {
    const source = Buffer.from('x€abcx');
    const buffer = source.subarray(1, source.length - 1);
    equal(buffer.utf8Slice(), '€abc');
    equal(buffer.utf8Slice(3), 'abc');
    equal(buffer.utf8Slice(3, 5), 'ab');
    equal(buffer.utf8Slice(5, 3), '');
    equal(buffer.utf8Slice(1, 3), '\ufffd\ufffd');
    assertThrows(() => buffer.utf8Slice(-1, 2), RangeError);
    assertThrows(() => buffer.utf8Slice(0, buffer.length + 1), RangeError);
});
