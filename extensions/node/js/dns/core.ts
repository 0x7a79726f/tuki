import { primordials } from 'tuki:core/primordials';
import {
    codedError,
    invalidArgType,
    invalidArgValue,
    validateInteger,
    validateString,
} from 'tuki:node/errors';
import { queueNextTick } from 'tuki:node/ops';
import {
    dnsConstants,
    dnsServers,
    dnsNormalizeServer,
    dnsIpFamily,
    dnsLookup,
    dnsLookupService,
    dnsReverseName,
    dnsQuery,
    dnsCancel,
} from 'tuki:node-dns/ops';
const {
    Error,
    TypeError,
    RangeError,
    NumberIsInteger,
    ArrayIsArray,
    ArrayPrototypeSlice,
    ArrayPrototypeSort,
    JSONParse,
    PromisePrototypeThen,
    Set,
    SetPrototypeAdd,
    SetPrototypeDelete,
    SetPrototypeGetSize,
    SetPrototypeValues,
    SetIteratorPrototypeNext,
    Uint8Array,
    Number,
    ObjectDefineProperty,
    SymbolFor,
    ReflectApply,
    TypedArrayBuffer,
} = primordials;

const lookupFlags = dnsConstants();
export const ADDRCONFIG = lookupFlags[0];
export const V4MAPPED = lookupFlags[1];
export const ALL = lookupFlags[2];
export const NODATA = 'ENODATA';
export const FORMERR = 'EFORMERR';
export const SERVFAIL = 'ESERVFAIL';
export const NOTFOUND = 'ENOTFOUND';
export const NOTIMP = 'ENOTIMP';
export const REFUSED = 'EREFUSED';
export const BADQUERY = 'EBADQUERY';
export const BADNAME = 'EBADNAME';
export const BADFAMILY = 'EBADFAMILY';
export const BADRESP = 'EBADRESP';
export const CONNREFUSED = 'ECONNREFUSED';
export const TIMEOUT = 'ETIMEOUT';
export const EOF = 'EOF';
export const FILE = 'EFILE';
export const NOMEM = 'ENOMEM';
export const DESTRUCTION = 'EDESTRUCTION';
export const BADSTR = 'EBADSTR';
export const BADFLAGS = 'EBADFLAGS';
export const NONAME = 'ENONAME';
export const BADHINTS = 'EBADHINTS';
export const NOTINITIALIZED = 'ENOTINITIALIZED';
export const LOADIPHLPAPI = 'ELOADIPHLPAPI';
export const ADDRGETNETWORKPARAMS = 'EADDRGETNETWORKPARAMS';
export const CANCELLED = 'ECANCELLED';
export const constants = {
    ADDRCONFIG,
    ALL,
    V4MAPPED,
    NODATA,
    FORMERR,
    SERVFAIL,
    NOTFOUND,
    NOTIMP,
    REFUSED,
    BADQUERY,
    BADNAME,
    BADFAMILY,
    BADRESP,
    CONNREFUSED,
    TIMEOUT,
    EOF,
    FILE,
    NOMEM,
    DESTRUCTION,
    BADSTR,
    BADFLAGS,
    NONAME,
    BADHINTS,
    NOTINITIALIZED,
    LOADIPHLPAPI,
    ADDRGETNETWORKPARAMS,
    CANCELLED,
};
const queries = {
    __proto__: null,
    A: 'queryA',
    AAAA: 'queryAaaa',
    ANY: 'queryAny',
    CAA: 'queryCaa',
    CNAME: 'queryCname',
    MX: 'queryMx',
    NAPTR: 'queryNaptr',
    NS: 'queryNs',
    PTR: 'queryPtr',
    SOA: 'querySoa',
    SRV: 'querySrv',
    TLSA: 'queryTlsa',
    TXT: 'queryTxt',
};
let defaultOrder = 'verbatim';
function orderValue(order: unknown): string {
    if (order !== 'verbatim' && order !== 'ipv4first' && order !== 'ipv6first')
        throw invalidArgValue('order', order, 'must be verbatim, ipv4first or ipv6first');
    return order;
}
export function setDefaultResultOrder(order: string): void {
    defaultOrder = orderValue(order);
}
export function getDefaultResultOrder(): string {
    return defaultOrder;
}
function hostname(value: unknown): string {
    validateString(value, 'hostname');
    return value as string;
}
function ipFamily(value: string): number {
    return dnsIpFamily(value);
}
function makeError(code: string, syscall: string, host: string): Error {
    const error: any = new Error(syscall + ' ' + code + ' ' + host);
    error.code = code;
    error.errno =
        code === 'ENOTFOUND'
            ? -3008
            : code === 'EAI_AGAIN'
              ? -3001
              : code === 'EAI_FAIL'
                ? -3004
                : code;
    error.syscall = syscall;
    error.hostname = host;
    return error;
}
function result(raw: string, syscall: string, host: string): any {
    const parsed = JSONParse(raw);
    const error = parsed[0];
    const value = parsed[1];
    if (error !== null) throw makeError(error, syscall, host);
    return value;
}
export function lookupArgs(host: unknown, options: any = {}) {
    if (host && typeof host !== 'string') throw invalidArgType('hostname', 'of type string', host);
    if (typeof options === 'number') options = { family: options };
    if (options === null || typeof options !== 'object')
        throw invalidArgType('options', 'of type object or number', options);
    let family = options.family ?? 0;
    if (family === 'IPv4') family = 4;
    if (family === 'IPv6') family = 6;
    if (family !== 0 && family !== 4 && family !== 6)
        throw invalidArgValue('options.family', family, 'must be 0, 4 or 6');
    const hints = options.hints ?? 0;
    validateInteger(hints, 'options.hints', 0, 0x7fffffff);
    if ((hints & ~(ADDRCONFIG | V4MAPPED | ALL)) !== 0)
        throw codedError(TypeError, 'ERR_INVALID_ARG_VALUE', 'Invalid lookup hints');
    if (options.all !== undefined && typeof options.all !== 'boolean')
        throw invalidArgType('options.all', 'of type boolean', options.all);
    if (options.verbatim !== undefined && typeof options.verbatim !== 'boolean')
        throw invalidArgType('options.verbatim', 'of type boolean', options.verbatim);
    const order =
        options.order === undefined
            ? options.verbatim === undefined
                ? defaultOrder
                : options.verbatim
                  ? 'verbatim'
                  : 'ipv4first'
            : orderValue(options.order);
    return { host: host as string, family, hints, order, all: options.all === true };
}
export async function lookupPrepared(o: ReturnType<typeof lookupArgs>): Promise<any> {
    const { host, family, hints, order, all } = o;
    if (!host) return all ? [] : { address: null, family: family || 4 };
    const literal = ipFamily(host);
    if (literal) {
        const value = { address: host, family: literal };
        return all ? [value] : value;
    }
    const rows: [string, number][] = result(
        await dnsLookup(host, family, hints),
        'getaddrinfo',
        host,
    );
    const preferred = order === 'ipv4first' ? 4 : order === 'ipv6first' ? 6 : 0;
    if (preferred)
        ArrayPrototypeSort(rows, (a, b) => Number(b[1] === preferred) - Number(a[1] === preferred));
    const addresses = [];
    for (let i = 0; i < rows.length; i++)
        addresses[i] = { address: rows[i][0], family: rows[i][1] };
    return all ? addresses : addresses[0];
}
export function serviceArgs(address: unknown, port: unknown): [string, number] {
    validateString(address, 'address');
    if (!ipFamily(address as string))
        throw invalidArgValue('address', address, 'must be a valid IP address');
    if (typeof port !== 'number' && typeof port !== 'string')
        throw invalidArgType('port', 'of type number or string', port);
    const p = Number(port);
    if (!NumberIsInteger(p) || p < 0 || p > 65535 || port === '')
        throw codedError(RangeError, 'ERR_SOCKET_BAD_PORT', 'Invalid port');
    return [address as string, p];
}
export async function servicePrepared(address: string, port: number) {
    const nameInfo = result(
        await dnsLookupService(address, port),
        'getnameinfo',
        address,
    );
    const hostname = nameInfo[0];
    const service = nameInfo[1];
    return { hostname, service };
}
// Returns the validated hostname. The record type is checked but never changed.
export function validateQuery(host: unknown, type: unknown): string {
    const h = hostname(host);
    if (typeof type !== 'string') throw invalidArgType('rrtype', 'of type string', type);
    if (queries[type] === undefined)
        throw invalidArgValue('rrtype', type, 'is not a supported record type');
    return h;
}
function formatRecord(record: any, type: string, ttl: boolean): any {
    if (record.type === 'TLSA') {
        record.certUsage = record.usage;
        delete record.usage;
        record.data = TypedArrayBuffer(new Uint8Array(record.data));
    }
    if (type === 'ANY') return record;
    if (type === 'A' || type === 'AAAA')
        return ttl ? { address: record.address, ttl: record.ttl } : record.address;
    if (type === 'CNAME' || type === 'NS' || type === 'PTR') return record.value;
    if (type === 'TXT') return record.entries;
    delete record.type;
    return record;
}
export class ResolverCore {
    #servers = dnsServers();
    #local4 = '';
    #local6 = '';
    #timeout: number;
    #tries: number;
    #maxTimeout: number;
    #pending = new Set<unknown>();
    constructor(options: any = {}) {
        if (options === null || typeof options !== 'object')
            throw invalidArgType('options', 'of type object', options);
        const timeout = options.timeout ?? -1;
        const tries = options.tries ?? 4;
        const max = options.maxTimeout ?? 0;
        validateInteger(timeout, 'options.timeout', -1, 0x7fffffff);
        validateInteger(tries, 'options.tries', 1, 0x7fffffff);
        validateInteger(max, 'options.maxTimeout', 0, 0x7fffffff);
        this.#timeout = timeout <= 0 ? 2000 : timeout;
        this.#tries = tries;
        this.#maxTimeout = max === 0 ? 0xffffffff : max;
    }
    getServers(): string[] {
        return ArrayPrototypeSlice(this.#servers);
    }
    setServers(servers: string[]): void {
        if (!ArrayIsArray(servers)) throw invalidArgType('servers', 'an Array', servers);
        if (SetPrototypeGetSize(this.#pending) !== 0)
            throw codedError(
                Error,
                'ERR_DNS_SET_SERVERS_FAILED',
                'Cannot set servers while a query is pending',
            );
        const values = [];
        for (let i = 0; i < servers.length; i++) {
            validateString(servers[i], 'servers[' + i + ']');
            const normalized = dnsNormalizeServer(servers[i]);
            if (normalized === undefined)
                throw codedError(
                    TypeError,
                    'ERR_INVALID_IP_ADDRESS',
                    'Invalid IP address: ' + servers[i],
                );
            values[i] = normalized;
        }
        this.#servers = values;
    }
    setLocalAddress(ipv4: string = '0.0.0.0', ipv6: string = '::'): void {
        validateString(ipv4, 'ipv4');
        validateString(ipv6, 'ipv6');
        if (ipFamily(ipv4) === 6 && ipv6 === '::') {
            ipv6 = ipv4;
            ipv4 = '0.0.0.0';
        }
        if (ipFamily(ipv4) !== 4 || ipFamily(ipv6) !== 6)
            throw invalidArgValue('address', ipv4, 'invalid local address family');
        this.#local4 = ipv4;
        this.#local6 = ipv6;
    }
    cancel(): void {
        const iterator = SetPrototypeValues(this.#pending);
        while (true) {
            const item = SetIteratorPrototypeNext(iterator);
            if (item.done) break;
            dnsCancel(item.value);
        }
    }
    async query(host: string, type: string, ttl = false, syscall = queries[type]): Promise<any> {
        const started = dnsQuery(
            host,
            type,
            this.#servers,
            this.#local4,
            this.#local6,
            this.#timeout,
            this.#tries,
            this.#maxTimeout,
        );
        const handle = started[0];
        const promise = started[1];
        SetPrototypeAdd(this.#pending, handle);
        try {
            const records = result(await promise, syscall, host);
            const output = [];
            for (let i = 0; i < records.length; i++)
                output[i] = formatRecord(records[i], type, ttl);
            return type === 'SOA' ? output[0] : output;
        } finally {
            SetPrototypeDelete(this.#pending, handle);
        }
    }
    reverse(ip: unknown): Promise<string[]> {
        const address = hostname(ip);
        const name = dnsReverseName(address);
        if (name === undefined)
            throw codedError(TypeError, 'ERR_INVALID_IP_ADDRESS', 'Invalid IP address: ' + address);
        return PromisePrototypeThen(
            this.query(name, 'PTR', false, 'getHostByAddr'),
            (value) => value,
            (error) => {
                if (error && typeof error === 'object' && typeof error.code === 'string')
                    throw makeError(error.code, 'getHostByAddr', address);
                throw error;
            },
        );
    }
}
export const shared = new ResolverCore();
export function ttlOption(options: any): boolean {
    if (options === undefined) return false;
    if (options === null || typeof options !== 'object')
        throw invalidArgType('options', 'of type object', options);
    if (options.ttl !== undefined && typeof options.ttl !== 'boolean')
        throw invalidArgType('options.ttl', 'of type boolean', options.ttl);
    return options.ttl === true;
}
export function callbackResult(
    promise: Promise<any>,
    callback: Function,
    shape: 'value' | 'lookup' | 'lookupAll' | 'service' = 'value',
): void {
    PromisePrototypeThen(
        promise,
        (value) => {
            queueNextTick(() => {
                if (shape === 'lookup')
                    ReflectApply(callback, undefined, [null, value.address, value.family]);
                else if (shape === 'service')
                    ReflectApply(callback, undefined, [null, value.hostname, value.service]);
                else ReflectApply(callback, undefined, [null, value]);
            });
        },
        (error) => queueNextTick(() => ReflectApply(callback, undefined, [error])),
    );
}
export function customPromisify(callback: Function, promise: Function): void {
    ObjectDefineProperty(callback, SymbolFor('nodejs.util.promisify.custom'), {
        value: promise,
        configurable: true,
    });
}
