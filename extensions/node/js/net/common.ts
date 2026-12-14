import { primordials } from 'tuki:core/primordials';
import { codedError } from 'tuki:node/errors';
import { netIp, netError } from 'tuki:node-net/ops';
import { TransportError } from 'tuki:tcp/private';
const { Error, TypeError, RangeError, Number, NumberIsInteger, String } = primordials;

let defaultAttemptTimeout = 250;
export function getDefaultAutoSelectFamilyAttemptTimeout(): number {
    return defaultAttemptTimeout;
}
export function normalizeAttemptTimeout(value: unknown): number {
    if (typeof value !== 'number')
        throw codedError(TypeError, 'ERR_INVALID_ARG_TYPE', 'Attempt timeout must be a number');
    if (!NumberIsInteger(value) || value < 1 || value > 0x7fffffff)
        throw codedError(
            RangeError,
            'ERR_OUT_OF_RANGE',
            'Attempt timeout must be an integer between 1 and 2147483647',
        );
    return value < 10 ? 10 : value;
}
export function setDefaultAutoSelectFamilyAttemptTimeout(value: number): void {
    defaultAttemptTimeout = normalizeAttemptTimeout(value);
}
export function isIP(input: unknown): 0 | 4 | 6 {
    return typeof input === 'string' ? netIp(input) : 0;
}
export function isIPv4(input: unknown): boolean {
    return isIP(input) === 4;
}
export function isIPv6(input: unknown): boolean {
    return isIP(input) === 6;
}
export function port(value: unknown, name = 'Port'): number {
    if (
        (typeof value !== 'number' && typeof value !== 'string') ||
        (typeof value === 'string' && value.trim() === '') ||
        !NumberIsInteger(Number(value)) ||
        Number(value) < 0 ||
        Number(value) > 65535
    )
        throw codedError(
            RangeError,
            'ERR_SOCKET_BAD_PORT',
            name + ' should be >= 0 and < 65536. Received ' + String(value),
        );
    return Number(value);
}
export function unsupported(name: string): never {
    throw codedError(Error, 'ERR_NOT_IMPLEMENTED', name + ' is not implemented');
}
export function options(args: any[], server = false): [any, Function | undefined] {
    const first = args[0];
    const last = args[args.length - 1];
    const callback = typeof last === 'function' ? last : undefined;
    if (first !== null && typeof first === 'object') return [first, callback];
    if (typeof first === 'string' && (first === '' || !NumberIsInteger(Number(first))))
        return [{ path: first }, callback];
    if (first === undefined || typeof first === 'function')
        return [server ? { port: 0 } : {}, callback];
    return [
        {
            port: first,
            host: typeof args[1] === 'string' ? args[1] : undefined,
            backlog: server
                ? typeof args[1] === 'number'
                    ? args[1]
                    : typeof args[2] === 'number'
                      ? args[2]
                      : undefined
                : undefined,
        },
        callback,
    ];
}
export function systemError(
    error: unknown,
    syscall?: string,
    address?: string,
    port?: number,
): any {
    if (!(error instanceof TransportError)) return error;
    if (error.syscall === 'TLS handshake') {
        const result: any = new Error(error.message);
        result.code =
            error.kind === 'TimedOut' ? 'ERR_TLS_HANDSHAKE_TIMEOUT' : 'ERR_TLS_HANDSHAKE_FAILED';
        result.syscall = 'TLS handshake';
        return result;
    }
    const call = syscall ?? error.syscall;
    const context = netError(error.errno ?? 0, error.kind, call);
    const suffix =
        address === undefined ? '' : ' ' + address + (port === undefined ? '' : ':' + port);
    const result: any = new Error(call + ' ' + context.code + suffix);
    result.code = context.code;
    result.errno = context.errno;
    result.syscall = call;
    if (address !== undefined) result.address = address;
    if (port !== undefined) result.port = port;
    return result;
}
export function addressObject(value: [string, number, string]) {
    return { address: value[0], port: value[1], family: value[2] };
}
