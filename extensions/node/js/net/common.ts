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
const {
    ArrayIsArray,
    ArrayPrototypeJoin,
    ArrayPrototypePush,
    ArrayPrototypeUnshift,
    BigInt,
    BigIntPrototypeToString,
    NumberParseInt,
    NumberPrototypeToString,
    RegExpPrototypeExec,
    StringPrototypeIncludes,
    StringPrototypeLastIndexOf,
    StringPrototypeSlice,
    StringPrototypeSplit,
    StringPrototypeToLowerCase,
    StringPrototypeTrim,
    Error,
    TypeError,
    RangeError,
    Number,
    NumberIsInteger,
    String,
} = primordials;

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
        (typeof value === 'string' && StringPrototypeTrim(value) === '') ||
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
    const input = family === 'ipv6' ? StringPrototypeSplit(address, '%')[0] : address;
    if (isIP(input) !== (family === 'ipv4' ? 4 : 6)) return undefined;
    if (family === 'ipv4') {
        let value = 0n;
        const parts = StringPrototypeSplit(input, '.');
        for (let i = 0; i < parts.length; i++) value = (value << 8n) | BigInt(parts[i]);
        return { family, value, address: input };
    }
    let hex = input;
    if (StringPrototypeIncludes(hex, '.')) {
        const index = StringPrototypeLastIndexOf(hex, ':');
        const tail = parseIP(StringPrototypeSlice(hex, index + 1), 'ipv4')!;
        hex =
            StringPrototypeSlice(hex, 0, index + 1) +
            BigIntPrototypeToString(tail.value >> 16n, 16) +
            ':' +
            BigIntPrototypeToString(tail.value & 0xffffn, 16);
    }
    const halves = StringPrototypeSplit(hex, '::');
    const left = halves[0] === '' ? [] : StringPrototypeSplit(halves[0], ':');
    const right =
        halves.length === 2 && halves[1] !== '' ? StringPrototypeSplit(halves[1], ':') : [];
    const groups: number[] = [];
    for (let i = 0; i < left.length; i++) groups[i] = NumberParseInt(left[i], 16);
    if (halves.length === 2) {
        while (groups.length < 8 - right.length) ArrayPrototypePush(groups, 0);
        for (let i = 0; i < right.length; i++)
            ArrayPrototypePush(groups, NumberParseInt(right[i], 16));
    }
    let value = 0n;
    for (let i = 0; i < groups.length; i++) value = (value << 16n) | BigInt(groups[i]);
    if (value >> 32n === 0xffffn) {
        const octets: string[] = [];
        for (let shift = 24n; shift >= 0n; shift -= 8n)
            octets[octets.length] = BigIntPrototypeToString((value >> shift) & 255n);
        return { family, value, address: '::ffff:' + ArrayPrototypeJoin(octets, '.') };
    }
    let bestStart = -1;
    let bestLength = 1;
    for (let i = 0; i < groups.length;) {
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
    const parts: string[] = [];
    for (let i = 0; i < groups.length; i++) parts[i] = NumberPrototypeToString(groups[i], 16);
    let canonical = '';
    for (let i = 0; i < parts.length; i++) {
        if (i === bestStart) {
            canonical += '::';
            i += bestLength - 1;
        } else {
            if (i !== 0 && i !== bestStart + bestLength) canonical += ':';
            canonical += parts[i];
        }
    }
    return { family, value, address: canonical };
}

function normalizeFamily(family: unknown): IPFamily | undefined {
    if (typeof family !== 'string') return undefined;
    const lower = StringPrototypeToLowerCase(family);
    return lower === 'ipv4' || lower === 'ipv6' ? lower : undefined;
}

let socketAddressIP: (value: unknown) => IPAddress | undefined;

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

    static {
        socketAddressIP = (value) =>
            typeof value === 'object' && value !== null && #ip in value ? value.#ip : undefined;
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
            address: this.#ip.address,
            port: this.#port,
            family: this.#ip.family,
            flowlabel: this.#flowlabel,
        };
    }
    static parse(input: string): SocketAddress | undefined {
        validateString(input, 'input');
        const ipv6 = RegExpPrototypeExec(/^\[([^\]]+)\](?::([0-9]+))?$/, input);
        const ipv4 = RegExpPrototypeExec(/^([^:]+)(?::([0-9]+))?$/, input);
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
    const ipAddress = socketAddressIP(address);
    if (ipAddress !== undefined) return ipAddress;
    validateString(address, 'address');
    validateString(family, 'family');
    const normalized = normalizeFamily(family);
    if (normalized === undefined) throw invalidArgValue('type', family, 'is invalid');
    const ip = parseIP(address, normalized);
    if (strict && ip === undefined)
        throw codedError(TypeError, 'ERR_INVALID_ADDRESS', 'Invalid socket address');
    return ip;
}

function ipFamilyLabel(family: IPFamily): string {
    return family === 'ipv4' ? 'IPv4' : 'IPv6';
}

let isBlockList: (value: unknown) => value is BlockList;
let addBlockAddress: (list: BlockList, address: string | SocketAddress, family: string) => void;
let addBlockSubnet: (
    list: BlockList,
    network: string | SocketAddress,
    prefix: number,
    family: string,
) => void;
let addBlockCIDR: (list: BlockList, cidr: string) => void;
export let checkBlockList: (
    list: BlockList,
    address: string | SocketAddress,
    family: string,
) => boolean;

export class BlockList {
    #rules: BlockRule[] = [];

    static {
        isBlockList = (value): value is BlockList =>
            typeof value === 'object' && value !== null && #rules in value;
        addBlockAddress = (list, address, family) => list.#addAddress(address, family);
        addBlockSubnet = (list, network, prefix, family) =>
            list.#addSubnet(network, prefix, family);
        addBlockCIDR = (list, cidr) => list.#addCIDR(cidr);
        checkBlockList = (list, address, family) => list.#check(address, family);
    }

    static isBlockList(value: unknown): value is BlockList {
        return isBlockList(value);
    }

    addAddress(address: string | SocketAddress, family = 'ipv4'): void {
        this.#addAddress(address, family);
    }

    #addAddress(address: string | SocketAddress, family: string): void {
        const ip = blockIP(address, family, true)!;
        ArrayPrototypeUnshift(this.#rules, {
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
        if (first.value > last.value) throw invalidArgValue('start', start, 'must come before end');
        ArrayPrototypeUnshift(this.#rules, {
            family: first.family,
            start: first.value,
            end: last.value,
            description:
                'Range: ' + ipFamilyLabel(first.family) + ' ' + first.address + '-' + last.address,
        });
    }

    addSubnet(network: string | SocketAddress, prefix: number, family = 'ipv4'): void {
        this.#addSubnet(network, prefix, family);
    }

    #addSubnet(network: string | SocketAddress, prefix: number, family: string): void {
        const ip = blockIP(network, family, true)!;
        const bits = ip.family === 'ipv4' ? 32 : 128;
        validateInteger(prefix, 'prefix', 0, bits);
        const hostBits = BigInt(bits - prefix);
        const start = (ip.value >> hostBits) << hostBits;
        ArrayPrototypeUnshift(this.#rules, {
            family: ip.family,
            start,
            end: start + (1n << hostBits) - 1n,
            description: 'Subnet: ' + ipFamilyLabel(ip.family) + ' ' + ip.address + '/' + prefix,
        });
    }

    check(address: string | SocketAddress, family = 'ipv4'): boolean {
        return this.#check(address, family);
    }

    #check(address: string | SocketAddress, family: string): boolean {
        const ip = blockIP(address, family, false);
        if (ip === undefined) return false;
        for (let i = 0; i < this.#rules.length; i++) {
            const rule = this.#rules[i];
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
        if (!ArrayIsArray(addresses)) throw invalidArgType('addresses', 'an Array', addresses);
        for (let i = 0; i < addresses.length; i++) addBlockAddress(this, addresses[i], family);
    }

    addCIDR(cidr: string): void {
        this.#addCIDR(cidr);
    }

    #addCIDR(cidr: string): void {
        validateString(cidr, 'cidr');
        const parts = StringPrototypeSplit(cidr, '/');
        if (parts.length !== 2 || RegExpPrototypeExec(/^[0-9]+$/, parts[1]) === null)
            throw invalidArgValue('cidr', cidr, 'is invalid');
        addBlockSubnet(
            this,
            parts[0],
            Number(parts[1]),
            StringPrototypeIncludes(parts[0], ':') ? 'ipv6' : 'ipv4',
        );
    }

    addCIDRs(cidrs: string[]): void {
        if (!ArrayIsArray(cidrs)) throw invalidArgType('cidrs', 'an Array', cidrs);
        for (let i = 0; i < cidrs.length; i++) addBlockCIDR(this, cidrs[i]);
    }

    get rules(): string[] {
        const rules: string[] = [];
        for (let i = 0; i < this.#rules.length; i++) rules[i] = this.#rules[i].description;
        return rules;
    }
}

export function validateBlockList(value: unknown): asserts value is BlockList | undefined {
    if (value !== undefined && !isBlockList(value))
        throw invalidArgType('options.blockList', 'an instance of BlockList', value);
}
