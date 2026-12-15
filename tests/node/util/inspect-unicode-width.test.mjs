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

test('inspect measures emoji sequences and combining marks in terminal columns', () => {
    for (const compact of [true, 1, 3]) {
        for (const colors of [false, true]) {
            for (const breakLength of [18, 24, 30, 36, 42, 60, 80]) {
                const options = { unicodeWidth: true, compact, colors, breakLength };
                const render = (value) =>
                    util
                        .stripVTControlCharacters(
                            util.inspect({ nested: { value, plain: 'x' } }, options),
                        )
                        .replace(value, 'TOKEN');
                for (const value of ['界', '🚀', '👩‍💻', '🇳🇵', '1️⃣']) {
                    equal(render(value), render('ZZ'));
                }
                equal(render('e\u0301'), render('Z'));
            }
        }
    }
});

test('formatWithOptions and inspect.defaultOptions honor unicodeWidth', () => {
    const value = { wide: '界', plain: 'x' };
    const options = { unicodeWidth: true, breakLength: 34 };
    equal(util.formatWithOptions(options, '%O', value), util.inspect(value, options));

    const previous = util.inspect.defaultOptions.unicodeWidth;
    try {
        util.inspect.defaultOptions.unicodeWidth = true;
        equal(util.inspect(value, { breakLength: 34 }), util.inspect(value, options));
        equal(
            util.inspect(value, { breakLength: 34, unicodeWidth: false }),
            "{ wide: '界', plain: 'x' }",
        );
    } finally {
        util.inspect.defaultOptions.unicodeWidth = previous;
    }
});
