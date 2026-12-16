// META: {"runtimes":["tuki"]}
import { Console } from 'node:console';
import { test, assertStrictEquals, assertThrows } from '../../harness/mod.mjs';

// Node's Console manages error listeners on the streams it writes to.
function createStream() {
    return {
        output: undefined,
        write(chunk) {
            this.output = chunk.slice(0, -1);
        },
        once() {},
        removeListener() {},
        listenerCount() {
            return 0;
        },
    };
}

test('console.table renders columns, missing values and primitive rows', () => {
    const stream = createStream();
    const console = new Console(stream);

    console.table([{ a: 1, b: 'x' }, { b: 'yy' }]);
    assertStrictEquals(
        stream.output,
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
        stream.output,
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
    assertStrictEquals(stream.output, 'hello');
    assertThrows(() => console.table([], 'bad'), { code: 'ERR_INVALID_ARG_TYPE' });
});

test('console.table aligns emoji sequences by terminal columns', () => {
    const stream = createStream();
    const console = new Console(stream);

    console.table([{ v: '👩‍💻' }, { v: '🇳🇵' }, { v: 'ab' }]);
    assertStrictEquals(
        stream.output,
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
