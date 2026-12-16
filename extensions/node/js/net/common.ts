import { primordials } from 'tuki:core/primordials';
import {
    codedError,
    invalidArgType,
    invalidArgValue,
    validateInteger,
    validateObject,
    validateString,
} from 'tuki:node/errors';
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

type IPFamily = 'ipv4' | 'ipv6';
type IPAddress = { family: IPFamily; value: bigint; address: string };
const mappedPrefix = 0xffffn << 32n;
const ipv4Mask = (1n << 32n) - 1n;

function parseIP(address: string, family: IPFamily): IPAddress | undefined {
    const input = family === 'ipv6' ? address.split('%')[0] : address;
    if (isIP(input) !== (family === 'ipv4' ? 4 : 6)) return undefined;
    if (family === 'ipv4') {
        let value = 0n;
        for (const part of input.split('.')) value = (value << 8n) | BigInt(part);
        return { family, value, address: input };
    }
    let hex = input;
    if (hex.includes('.')) {
        const index = hex.lastIndexOf(':');
        const tail = parseIP(hex.slice(index + 1), 'ipv4')!;
        hex =
            hex.slice(0, index + 1) +
            (tail.value >> 16n).toString(16) +
            ':' +
            (tail.value & 0xffffn).toString(16);
    }
    const halves = hex.split('::');
    const left = halves[0] === '' ? [] : halves[0].split(':');
    const right = halves.length === 2 && halves[1] !== '' ? halves[1].split(':') : [];
    const groups = left.map((part) => parseInt(part, 16));
    if (halves.length === 2) {
        while (groups.length < 8 - right.length) groups.push(0);
        for (const part of right) groups.push(parseInt(part, 16));
    }
    let value = 0n;
    for (const group of groups) value = (value << 16n) | BigInt(group);
    if (value >> 32n === 0xffffn) {
        const octets = [24n, 16n, 8n, 0n].map((shift) =>
            ((value >> shift) & 255n).toString(),
        );
        return { family, value, address: '::ffff:' + octets.join('.') };
    }
    let bestStart = -1;
    let bestLength = 1;
    for (let i = 0; i < groups.length; ) {
        if (groups[i] !== 0) {
            i++;
            continue;
        }
        let end = i + 1;
        while (end < groups.length && groups[end] === 0) end++;
        if (end - i > bestLength) {
            bestStart = i;
            bestLength = end - i;
        }
        i = end;
    }
    const parts = groups.map((group) => group.toString(16));
    const canonical =
        bestStart === -1
            ? parts.join(':')
            : parts.slice(0, bestStart).join(':') +
              '::' +
              parts.slice(bestStart + bestLength).join(':');
    return { family, value, address: canonical };
}

function normalizeFamily(family: unknown): IPFamily | undefined {
    if (typeof family !== 'string') return undefined;
    const lower = family.toLowerCase();
    return lower === 'ipv4' || lower === 'ipv6' ? lower : undefined;
}

export class SocketAddress {
    #ip: IPAddress;
    #port: number;
    #flowlabel: number;

    constructor(
        options: { address?: string; family?: string; port?: number; flowlabel?: number } = {},
    ) {
        validateObject(options, 'options');
        const family = normalizeFamily(options.family === undefined ? 'ipv4' : options.family);
        if (family === undefined)
            throw invalidArgValue('options.family', options.family, 'is invalid');
        const address = options.address ?? (family === 'ipv4' ? '127.0.0.1' : '::');
        validateString(address, 'options.address');
        const p = options.port === undefined ? 0 : options.port;
        validateInteger(p, 'options.port', 0, 65535);
        const flowlabel = options.flowlabel === undefined ? 0 : options.flowlabel;
        validateInteger(flowlabel, 'options.flowlabel', 0, 0xfffff);
        const ip = parseIP(address, family);
        if (ip === undefined)
            throw codedError(TypeError, 'ERR_INVALID_ADDRESS', 'Invalid socket address');
        this.#ip = ip;
        this.#port = p;
        this.#flowlabel = family === 'ipv6' ? flowlabel : 0;
    }

    get address(): string {
        return this.#ip.address;
    }
    get family(): IPFamily {
        return this.#ip.family;
    }
    get port(): number {
        return this.#port;
    }
    get flowlabel(): number {
        return this.#flowlabel;
    }
    toJSON() {
        return {
            address: this.address,
            port: this.port,
            family: this.family,
            flowlabel: this.flowlabel,
        };
    }
    static parse(input: string): SocketAddress | undefined {
        validateString(input, 'input');
        const ipv6 = /^\[([^\]]+)\](?::([0-9]+))?$/.exec(input);
        const ipv4 = /^([^:]+)(?::([0-9]+))?$/.exec(input);
        if (isIP(input) === 6) return new SocketAddress({ address: input, family: 'ipv6' });
        const match = ipv6 ?? ipv4;
        if (match === null) return undefined;
        const p = match[2] === undefined ? 0 : Number(match[2]);
        if (p > 65535) return undefined;
        try {
            return new SocketAddress({
                address: match[1],
                family: ipv6 === null ? 'ipv4' : 'ipv6',
                port: p,
            });
        } catch {
            return undefined;
        }
    }
}

type BlockRule = { family: IPFamily; start: bigint; end: bigint; description: string };

function blockIP(
    address: string | SocketAddress,
    family: string,
    strict: boolean,
): IPAddress | undefined {
    if (address instanceof SocketAddress) return parseIP(address.address, address.family);
    validateString(address, 'address');
    validateString(family, 'family');
    const normalized = normalizeFamily(family);
    if (normalized === undefined)
        throw invalidArgValue('type', family, 'is invalid');
    const ip = parseIP(address, normalized);
    if (strict && ip === undefined)
        throw codedError(TypeError, 'ERR_INVALID_ADDRESS', 'Invalid socket address');
    return ip;
}

function ipFamilyLabel(family: IPFamily): string {
    return family === 'ipv4' ? 'IPv4' : 'IPv6';
}

export class BlockList {
    #rules: BlockRule[] = [];

    static isBlockList(value: unknown): value is BlockList {
        return typeof value === 'object' && value !== null && #rules in value;
    }

    addAddress(address: string | SocketAddress, family = 'ipv4'): void {
        const ip = blockIP(address, family, true)!;
        this.#rules.unshift({
            family: ip.family,
            start: ip.value,
            end: ip.value,
            description: 'Address: ' + ipFamilyLabel(ip.family) + ' ' + ip.address,
        });
    }

    addRange(start: string | SocketAddress, end: string | SocketAddress, family = 'ipv4'): void {
        const first = blockIP(start, family, true)!;
        const last = blockIP(end, family, true)!;
        if (first.family !== last.family)
            throw invalidArgValue('end', end, 'must have the same address family as start');
        if (first.value > last.value)
            throw invalidArgValue('start', start, 'must come before end');
        this.#rules.unshift({
            family: first.family,
            start: first.value,
            end: last.value,
            description:
                'Range: ' + ipFamilyLabel(first.family) + ' ' + first.address + '-' + last.address,
        });
    }

    addSubnet(network: string | SocketAddress, prefix: number, family = 'ipv4'): void {
        const ip = blockIP(network, family, true)!;
        const bits = ip.family === 'ipv4' ? 32 : 128;
        validateInteger(prefix, 'prefix', 0, bits);
        const hostBits = BigInt(bits - prefix);
        const start = (ip.value >> hostBits) << hostBits;
        this.#rules.unshift({
            family: ip.family,
            start,
            end: start + (1n << hostBits) - 1n,
            description: 'Subnet: ' + ipFamilyLabel(ip.family) + ' ' + ip.address + '/' + prefix,
        });
    }

    check(address: string | SocketAddress, family = 'ipv4'): boolean {
        const ip = blockIP(address, family, false);
        if (ip === undefined) return false;
        for (const rule of this.#rules) {
            let value = ip.value;
            if (rule.family !== ip.family) {
                if (ip.family === 'ipv4') value |= mappedPrefix;
                else {
                    if (value >> 32n !== 0xffffn) continue;
                    value &= ipv4Mask;
                }
            }
            if (value >= rule.start && value <= rule.end) return true;
        }
        return false;
    }

    get size(): number {
        return this.#rules.length;
    }

    clear(): void {
        this.#rules = [];
    }

    addAddresses(addresses: (string | SocketAddress)[], family = 'ipv4'): void {
        if (!Array.isArray(addresses)) throw invalidArgType('addresses', 'an Array', addresses);
        for (const address of addresses) this.addAddress(address, family);
    }

    addCIDR(cidr: string): void {
        validateString(cidr, 'cidr');
        const parts = cidr.split('/');
        if (parts.length !== 2 || !/^[0-9]+$/.test(parts[1]))
            throw invalidArgValue('cidr', cidr, 'is invalid');
        this.addSubnet(parts[0], Number(parts[1]), parts[0].includes(':') ? 'ipv6' : 'ipv4');
    }

    addCIDRs(cidrs: string[]): void {
        if (!Array.isArray(cidrs)) throw invalidArgType('cidrs', 'an Array', cidrs);
        for (const cidr of cidrs) this.addCIDR(cidr);
    }

    get rules(): string[] {
        return this.#rules.map((rule) => rule.description);
    }
}

export function validateBlockList(value: unknown): asserts value is BlockList | undefined {
    if (value !== undefined && !BlockList.isBlockList(value))
        throw invalidArgType('options.blockList', 'an instance of BlockList', value);
}
