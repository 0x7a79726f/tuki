import { primordials } from 'tuki:core/primordials';
import { inspect, formatWithOptions, type InspectOptions } from 'node:util';
import { enqueueMicrotask } from 'tuki:core/ops';
import { createTextDecoder, nodeEncode, textDecode } from 'tuki:encoding/ops';
import { readFileAsync } from 'tuki:fs/ops';
import { consoleColorsEnabled } from 'tuki:node/ops';
import { scheduleTimer } from 'tuki:timers/ops';
import { double, later } from 'tuki:probe/ops';

// Resolve public aliases to implementation types without importing Node's ambient APIs.
export type RegisteredModules = [
    typeof import('node:buffer'),
    typeof import('buffer'),
    typeof import('node:console'),
    typeof import('console'),
    typeof import('node:fs'),
    typeof import('fs'),
    typeof import('node:fs/promises'),
    typeof import('fs/promises'),
    typeof import('node:timers'),
    typeof import('timers'),
    typeof import('node:timers/promises'),
    typeof import('timers/promises'),
    typeof import('node:util'),
    typeof import('util'),
    typeof import('node:util/types'),
    typeof import('util/types'),
    typeof import('node:net'),
    typeof import('net'),
    typeof import('node:tls'),
    typeof import('tls'),
    typeof import('node:dgram'),
    typeof import('dgram'),
    typeof import('node:dns'),
    typeof import('dns'),
    typeof import('node:dns/promises'),
    typeof import('dns/promises'),
    typeof import('tuki:tcp/private'),
    typeof import('tuki:tls/private'),
    typeof import('tuki:udp/private'),
    typeof import('tuki:workers/interfaces'),
    typeof import('tuki:node-net/socket'),
    typeof import('tuki:node-dns/core'),
    typeof import('tuki:node/util-brands'),
    typeof import('probe:api'),
    typeof import('probe'),
    typeof import('tuki:probe/private'),
    typeof import('probe-private'),
];

export function nativeOperationTypes() {
    const bytes: Uint8Array = nodeEncode('hello', 'utf8');
    const decoder = createTextDecoder('utf-8', false, false);
    const decoded: string = textDecode(decoder, bytes, false);
    const file: Promise<Uint8Array> = readFileAsync('example.txt', 0);
    const timer: number = scheduleTimer(() => {}, 1, false);
    const syncResult: number = double(2);
    const asyncResult: Promise<number> = later(2);

    const colors: boolean = consoleColorsEnabled();

    enqueueMicrotask(() => {});
    primordials.ArrayIsArray(bytes);

    return { decoded, file, timer, syncResult, asyncResult, colors };
}

export function rejectInvalidNativeArguments() {
    // These checks fail if native declarations are replaced with untyped module stubs.
    // @ts-expect-error Native encoding accepts strings.
    nodeEncode(42, 'utf8');

    // @ts-expect-error Decoder handles must come from the native factory.
    textDecode({}, new Uint8Array(), false);

    // @ts-expect-error Native scheduling requires a callback.
    enqueueMicrotask(42);

    // @ts-expect-error Fixture operations retain their argument types.
    double('2');
}

// @ts-expect-error Unsupported modules must not resolve through a wildcard declaration.
export type MissingModule = typeof import('node:module-that-does-not-exist');

export function inspectOptionTypes() {
    const options: InspectOptions = { unicodeWidth: true, breakLength: 40 };
    const value: string = inspect({ wide: '界' }, options);
    formatWithOptions(options, '%O', value);
    inspect.defaultOptions.unicodeWidth = false;

    // @ts-expect-error Unicode width is a boolean option.
    inspect(value, { unicodeWidth: 'yes' });
    return value;
}
