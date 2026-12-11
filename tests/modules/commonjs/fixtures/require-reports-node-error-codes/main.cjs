const { assert, assertStrictEquals: equal } = require('../harness/scenario.mjs');
function codeOf(operation) {
    try {
        operation();
    } catch (error) {
        return error.code;
    }

    return 'no error';
}

equal(
    codeOf(() => require('./missing.cjs')),
    'MODULE_NOT_FOUND',
);
equal(
    codeOf(() => require('missing-package')),
    'MODULE_NOT_FOUND',
);
equal(
    codeOf(() => require(1)),
    'ERR_INVALID_ARG_TYPE',
);
equal(
    codeOf(() => require('')),
    'ERR_INVALID_ARG_VALUE',
);
equal(
    codeOf(() => require('./component.jsx')),
    'ERR_UNKNOWN_FILE_EXTENSION',
);
equal(
    codeOf(() => require('./addon.node')),
    'ERR_DLOPEN_DISABLED',
);
equal(
    codeOf(() => require('tuki:core/commonjs')),
    'ERR_ACCESS_DENIED',
);
console.log('@@TUKI_SCENARIO_COMPLETE@@');
