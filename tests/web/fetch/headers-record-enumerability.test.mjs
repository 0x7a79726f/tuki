// META: {"runtimes":["tuki"]}
// Node.js 24 also copies non-enumerable keys, which Web IDL record conversion skips.
import { test, assertEquals } from '../../harness/mod.mjs';

test('Headers skips non-enumerable record keys', () => {
    const record = { visible: 'yes' };

    Object.defineProperty(record, 'hidden', { value: 'no', enumerable: false });
    assertEquals([...new Headers(record)], [['visible', 'yes']]);
});
