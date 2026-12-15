import { builtinModules, createRequire, isBuiltin } from 'node:module';
import { test, assertStrictEquals as equal, assertThrows } from '../../harness/mod.mjs';

const require = createRequire(import.meta.url);

const legacyModules = [
    '_http_agent',
    '_http_client',
    '_http_common',
    '_http_incoming',
    '_http_outgoing',
    '_http_server',
    '_stream_duplex',
    '_stream_passthrough',
    '_stream_readable',
    '_stream_transform',
    '_stream_wrap',
    '_stream_writable',
    '_tls_common',
    '_tls_wrap',
    'sys',
    'wasi',
];

// Warnings are emitted on a later tick, so keep listening until the queue drains.
async function collectWarnings(load) {
    const warnings = [];
    const listener = (warning) => warnings.push(warning);
    process.on('warning', listener);
    try {
        load();
        await new Promise((resolve) => setImmediate(resolve));
    } finally {
        process.off('warning', listener);
    }
    return warnings;
}

test('legacy and scheme-only builtins are listed and resolvable', () => {
    for (const name of legacyModules) {
        equal(builtinModules.includes(name), true, name);
        equal(isBuiltin(name), true, name);
        equal(isBuiltin('node:' + name), true, name);
    }

    for (const name of ['node:sea', 'node:test/reporters']) {
        equal(builtinModules.includes(name), true, name);
        equal(isBuiltin(name), true, name);
    }
    equal(isBuiltin('sea'), false);
    equal(isBuiltin('test/reporters'), false);
});

test('sys is util and warns with DEP0025 when first loaded', async () => {
    let sys;
    const warnings = await collectWarnings(() => {
        sys = require('sys');
    });

    equal(sys, require('node:util'));
    equal(warnings.length, 1);
    equal(warnings[0].name, 'DeprecationWarning');
    equal(warnings[0].code, 'DEP0025');
});

test('legacy stream modules export the stream classes', () => {
    const stream = require('node:stream');

    equal(require('_stream_duplex'), stream.Duplex);
    equal(require('_stream_passthrough'), stream.PassThrough);
    equal(require('_stream_readable'), stream.Readable);
    equal(require('_stream_transform'), stream.Transform);
    equal(require('_stream_writable'), stream.Writable);
});

test('_stream_wrap warns with DEP0125 and exports a class', async () => {
    let JSStreamSocket;
    const warnings = await collectWarnings(() => {
        JSStreamSocket = require('_stream_wrap');
    });

    equal(typeof JSStreamSocket, 'function');
    equal(warnings.length, 1);
    equal(warnings[0].code, 'DEP0125');
});

test('legacy HTTP and TLS modules share the public classes', () => {
    const http = require('node:http');
    const tls = require('node:tls');

    equal(require('_http_agent').Agent, http.Agent);
    equal(require('_http_agent').globalAgent, http.globalAgent);
    equal(require('_http_client').ClientRequest, http.ClientRequest);
    equal(require('_http_incoming').IncomingMessage, http.IncomingMessage);
    equal(require('_http_outgoing').OutgoingMessage, http.OutgoingMessage);
    equal(require('_http_outgoing').validateHeaderName, http.validateHeaderName);
    equal(require('_http_server').Server, http.Server);
    equal(require('_http_server').ServerResponse, http.ServerResponse);
    equal(require('_http_server').STATUS_CODES, http.STATUS_CODES);
    equal(require('_tls_common').createSecureContext, tls.createSecureContext);
    equal(require('_tls_wrap').connect, tls.connect);
    equal(require('_tls_wrap').Server, tls.Server);
});

test('_http_common checks tokens and header characters', () => {
    const common = require('_http_common');

    equal(common.CRLF, '\r\n');
    equal(common.methods.includes('GET'), true);
    equal(common._checkIsHttpToken('x-request-id'), true);
    equal(common._checkIsHttpToken('bad header'), false);
    equal(common._checkInvalidHeaderChar('plain value'), false);
    equal(common._checkInvalidHeaderChar('bad\nvalue'), true);
    equal(common.chunkExpression.test('gzip, chunked'), true);
    equal(common.continueExpression.test('100-continue'), true);
});

test('node:sea reports that the process is not a single executable application', () => {
    const sea = require('node:sea');

    equal(sea.isSea(), false);
    for (const name of ['getAsset', 'getRawAsset', 'getAssetAsBlob']) {
        assertThrows(() => sea[name]('asset'), {
            code: 'ERR_NOT_IN_SINGLE_EXECUTABLE_APPLICATION',
        });
        assertThrows(() => sea[name](1), { code: 'ERR_INVALID_ARG_TYPE' });
    }
    assertThrows(() => sea.getAssetKeys(), {
        code: 'ERR_NOT_IN_SINGLE_EXECUTABLE_APPLICATION',
    });
});

test('node:test/reporters exports the reporter names', () => {
    const reporters = require('node:test/reporters');

    for (const name of ['dot', 'junit', 'spec', 'tap', 'lcov']) {
        equal(typeof reporters[name], 'function', name);
    }
});

test('wasi exports the WASI class', () => {
    equal(typeof require('wasi').WASI, 'function');
});
