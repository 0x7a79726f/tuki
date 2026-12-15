// META: {"runtimes":["tuki"]}
import util from 'node:util';
import { test, assertStrictEquals as equal } from '../../harness/mod.mjs';

test('inspect uses display width for Unicode line breaks', () => {
    equal(
        util.inspect({ wide: '界', plain: 'x' }, { breakLength: 34 }),
        "{ wide: '界', plain: 'x' }",
    );
    equal(
        util.inspect({ wide: '界', plain: 'x' }, { breakLength: 34, unicodeWidth: true }),
        "{\n  wide: '界',\n  plain: 'x'\n}",
    );
    equal(
        util.inspect({ accent: 'e\u0301', plain: 'x' }, { breakLength: 36, unicodeWidth: true }),
        "{ accent: 'e\u0301', plain: 'x' }",
    );
    equal(
        util.inspect({ emoji: '😀', plain: 'x' }, { breakLength: 35, unicodeWidth: true }),
        "{\n  emoji: '😀',\n  plain: 'x'\n}",
    );
});
