// Inline evaluation with the semantics of Node's `--eval` and `--print`, from
// lib/internal/main/eval_string.js and lib/internal/process/execution.js in Node 24.
// The CLI defines `options` before this source: `{ source, print, script }`. With
// `script: false`, the module only installs the built-in module globals before the
// input runs as an ES module.
import { Module, builtinModules, createRequire } from 'node:module';
import { join } from 'node:path';
import process from 'node:process';
import { runInThisContext } from 'node:vm';

// addBuiltinLibsToObject(): every built-in module that a user can require by a bare
// name is a lazy, non-enumerable global. Assigning to one replaces it with an ordinary
// global, as if no built-in global had existed.
function addBuiltinLibsToObject(object) {
    const require = createRequire(join(process.cwd(), '[eval]'));

    for (const name of builtinModules) {
        if (
            name.startsWith('_') ||
            name.includes('/') ||
            name.includes(':') ||
            Object.hasOwn(object, name)
        ) {
            continue;
        }

        const setReal = (value) => {
            delete object[name];
            object[name] = value;
        };

        Object.defineProperty(object, name, {
            __proto__: null,
            get: () => {
                const library = require(name);

                Object.defineProperty(object, name, {
                    __proto__: null,
                    get: () => library,
                    set: setReal,
                    configurable: true,
                    enumerable: false,
                });

                return library;
            },
            set: setReal,
            configurable: true,
            enumerable: false,
        });
    }
}

// evalScript(): the input is a script in the global scope of a CommonJS module named
// `[eval]`, whose bindings are globals.
function evaluateScript(source, print) {
    const directory = process.cwd();
    const module = new Module('[eval]');

    module.filename = join(directory, '[eval]');
    module.paths = Module._nodeModulePaths(directory);

    globalThis.module = module;
    globalThis.exports = module.exports;
    globalThis.__dirname = '.';
    globalThis.require = createRequire(module.filename);
    globalThis.__filename = '[eval]';

    // For backward compatibility, the identifier `crypto` names `node:crypto` rather than
    // Web Crypto in script input.
    let body = source;

    if (/\bcrypto\b/.test(body)) {
        body = print
            ? `let crypto=require("node:crypto");{${body}}`
            : `(crypto=>{{${body}}})(require('node:crypto'))`;
    }

    const result = runInThisContext(body, { filename: '[eval]' });

    if (print) {
        process.on('exit', () => console.log(result));
    }
}

addBuiltinLibsToObject(globalThis);

if (options.script) {
    evaluateScript(options.source, options.print);
}
