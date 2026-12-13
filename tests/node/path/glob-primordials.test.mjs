// META: {"runtimes":["tuki"]}
import path from 'node:path';
import { test, assertStrictEquals as equal } from '../../harness/mod.mjs';

test('glob results survive cache eviction and intrinsics changed before first use', () => {
    const originalExec = RegExp.prototype.exec;
    const originalLowerCase = String.prototype.toLowerCase;
    const originalMapGet = Map.prototype.get;

    try {
        RegExp.prototype.exec = () => {
            throw new Error('mutated exec');
        };
        String.prototype.toLowerCase = () => {
            throw new Error('mutated lowercase');
        };
        Map.prototype.get = () => {
            throw new Error('mutated map');
        };

        for (let i = 0; i < 300; i++) {
            equal(path.posix.matchesGlob(`a/x${i}.js`, `a/@(x${i}|y).js`), true);
        }

        equal(path.posix.matchesGlob('a/x0.js', 'a/@(x0|y).js'), true);
    } finally {
        RegExp.prototype.exec = originalExec;
        String.prototype.toLowerCase = originalLowerCase;
        Map.prototype.get = originalMapGet;
    }
});
