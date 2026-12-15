// META: {"runtimes":["tuki"]}
import { Console } from 'node:console';
import { test, assertStrictEquals, assertThrows } from '../../harness/mod.mjs';

test('console.table renders columns, missing values and primitive rows', () => {
    let output;
    const console = new Console({
        write(chunk) {
            output = chunk.slice(0, -1);
        },
    });

    console.table([{ a: 1, b: 'x' }, { b: 'yy' }]);
    assertStrictEquals(
        output,
        [
            '┌─────────┬───┬──────┐',
            '│ (index) │ a │ b    │',
            '├─────────┼───┼──────┤',
            "│ 0       │ 1 │ 'x'  │",
            "│ 1       │   │ 'yy' │",
            '└─────────┴───┴──────┘',
        ].join('\n'),
    );

    console.table([1, 2], ['missing']);
    assertStrictEquals(
        output,
        [
            '┌─────────┬─────────┐',
            '│ (index) │ missing │',
            '├─────────┼─────────┤',
            '│ 0       │         │',
            '│ 1       │         │',
            '└─────────┴─────────┘',
        ].join('\n'),
    );
    console.table('hello');
    assertStrictEquals(output, 'hello');
    assertThrows(() => console.table([], 'bad'), { code: 'ERR_INVALID_ARG_TYPE' });
});

test('console.table aligns emoji sequences by terminal columns', () => {
    let output;
    const console = new Console({
        write(chunk) {
            output = chunk.slice(0, -1);
        },
    });

    console.table([{ v: '👩‍💻' }, { v: '🇳🇵' }, { v: 'ab' }]);
    assertStrictEquals(
        output,
        [
            '┌─────────┬──────┐',
            '│ (index) │ v    │',
            '├─────────┼──────┤',
            "│ 0       │ '👩‍💻' │",
            "│ 1       │ '🇳🇵' │",
            "│ 2       │ 'ab' │",
            '└─────────┴──────┘',
        ].join('\n'),
    );
});
