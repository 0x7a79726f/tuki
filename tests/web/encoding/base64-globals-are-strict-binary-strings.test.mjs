// META: {"runtimes":["tuki","node","generic"]}
import { test, assert, assertStrictEquals as equal } from '../../harness/mod.mjs';

test('base64 globals are strict binary strings', async () => {
    let binary = '';

    for (let i = 0; i < 256; i++) binary += String.fromCharCode(i);

    equal(atob(btoa(binary)), binary);
    equal(atob(' Y Q ==\t\n'), 'a');
    equal(atob('YQ'), 'a');
    equal(atob('YR=='), 'a');

    for (const input of ['a', '===', 'YQ===', '_w==', 'YQ=Z', 'YQ\u00a0==', '💩']) {
        let threw = false;

        try {
            atob(input);
        } catch (error) {
            threw =
                error instanceof DOMException &&
                error.name === 'InvalidCharacterError' &&
                error.code === 5;
        }

        assert(threw, input);
    }

    for (const input of ['Ā', '\ud800', '💩']) {
        let threw = false;

        try {
            btoa(input);
        } catch (error) {
            threw = error instanceof DOMException && error.name === 'InvalidCharacterError';
        }

        assert(threw);
    }

    for (const operation of [
        () => atob(),
        () => btoa(),
        () => atob(Symbol()),
        () => btoa(Symbol()),
    ]) {
        let threw = false;

        try {
            operation();
        } catch (error) {
            threw = error instanceof TypeError;
        }

        assert(threw);
    }
});
