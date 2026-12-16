import { WriteStream } from 'node:tty';
import { test, assertStrictEquals as equal, assertThrows } from '../../harness/mod.mjs';

const { getColorDepth, hasColors } = WriteStream.prototype;

test('FORCE_COLOR selects the color depth and unknown values disable colors', () => {
    equal(getColorDepth({ FORCE_COLOR: '' }), 4);
    equal(getColorDepth({ FORCE_COLOR: 'true' }), 4);
    equal(getColorDepth({ FORCE_COLOR: '2' }), 8);
    equal(getColorDepth({ FORCE_COLOR: '3' }), 24);
    equal(getColorDepth({ FORCE_COLOR: '0' }), 1);
    equal(getColorDepth({ FORCE_COLOR: 'yes' }), 1);
});

test('empty NO_COLOR and NODE_DISABLE_COLORS values are ignored', () => {
    equal(getColorDepth({ TERM: 'xterm-256color', NO_COLOR: '' }), 8);
    equal(getColorDepth({ TERM: 'xterm-256color', NODE_DISABLE_COLORS: '' }), 8);
    equal(getColorDepth({ TERM: 'xterm-256color', NO_COLOR: '1' }), 1);
});

test('terminal names, programs and CI services follow Node', () => {
    equal(getColorDepth({ TERM: 'xterm-kitty' }), 24);
    equal(getColorDepth({ TERM: 'screen' }), 4);
    equal(getColorDepth({ TERM_PROGRAM: 'iTerm.app', TERM_PROGRAM_VERSION: '3.5.0' }), 24);
    equal(getColorDepth({ TERM_PROGRAM: 'Apple_Terminal' }), 8);
    equal(getColorDepth({ CI: '1', GITLAB_CI: '1' }), 8);
    equal(getColorDepth({ CI: '1' }), 1);
    equal(getColorDepth({ COLORTERM: 'yes' }), 4);
    equal(getColorDepth({}), 1);
});

test('hasColors validates the requested count', () => {
    equal(hasColors(256, { TERM: 'xterm-256color' }), true);
    equal(hasColors({ TERM: 'xterm-256color' }), true);
    assertThrows(() => hasColors(1, {}), { code: 'ERR_OUT_OF_RANGE' });
});
