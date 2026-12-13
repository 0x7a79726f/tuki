import { parseEnv } from 'node:util';
import { test, assertEquals as equal } from '../../harness/mod.mjs';

test('dotenv documented syntax and literal string values', () => {
    equal(
        parseEnv(
            [
                '# comment',
                'export FOO = 0',
                'BAR=true',
                'JSON={ "x": 1 }',
                'HASH="# not a comment"',
                "SINGLE='  spaced  '",
                'MULTI="one\\ntwo"',
                "LITERAL='one\\ntwo'",
                'DUP=one',
                'DUP=two',
                'EMPTY=',
                'LAST=value',
            ].join('\r\n'),
        ),
        {
            FOO: '0',
            BAR: 'true',
            JSON: '{ "x": 1 }',
            HASH: '# not a comment',
            SINGLE: '  spaced  ',
            MULTI: 'one\ntwo',
            LITERAL: 'one\\ntwo',
            DUP: 'two',
            EMPTY: '',
            LAST: 'value',
        },
    );
});
