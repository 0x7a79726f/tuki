import { validateFunction } from 'tuki:node/errors';
import {
    ResolverCore,
    shared,
    constants,
    lookupArgs,
    lookupPrepared,
    serviceArgs,
    servicePrepared,
    validateQuery,
    ttlOption,
    callbackResult,
    customPromisify,
    setDefaultResultOrder,
    getDefaultResultOrder,
} from 'tuki:node-dns/core';
import promises from 'node:dns/promises';
export {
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
    setDefaultResultOrder,
    getDefaultResultOrder,
} from 'tuki:node-dns/core';
export { promises };

export class Resolver {
    #core: ResolverCore;
    constructor(options?: any) {
        this.#core = new ResolverCore(options);
    }
    getServers() {
        return this.#core.getServers();
    }
    setServers(servers: string[]) {
        this.#core.setServers(servers);
    }
    setLocalAddress(ipv4?: string, ipv6?: string) {
        this.#core.setLocalAddress(ipv4, ipv6);
    }
    cancel() {
        this.#core.cancel();
    }
    resolve(host: string, type: string | Function, callback?: Function): void {
        if (typeof type === 'function') {
            callback = type;
            type = 'A';
        }
        validateFunction(callback, 'callback');
        const [h, t] = validateQuery(host, type);
        callbackResult(this.#core.query(h, t), callback!);
    }
    reverse(ip: string, callback: Function): void {
        validateFunction(callback, 'callback');
        callbackResult(this.#core.reverse(ip), callback);
    }
    resolve4(host: string, options: any, callback?: Function): void {
        if (typeof options === 'function') {
            callback = options;
            options = undefined;
        }
        validateFunction(callback, 'callback');
        const [h, t] = validateQuery(host, 'A');
        callbackResult(this.#core.query(h, t, ttlOption(options)), callback!);
    }
    resolve6(host: string, options: any, callback?: Function): void {
        if (typeof options === 'function') {
            callback = options;
            options = undefined;
        }
        validateFunction(callback, 'callback');
        const [h, t] = validateQuery(host, 'AAAA');
        callbackResult(this.#core.query(h, t, ttlOption(options)), callback!);
    }
    resolveAny(host: string, callback: Function): void {
        validateFunction(callback, 'callback');
        const [h, t] = validateQuery(host, 'ANY');
        callbackResult(this.#core.query(h, t), callback);
    }
    resolveCaa(host: string, callback: Function): void {
        validateFunction(callback, 'callback');
        const [h, t] = validateQuery(host, 'CAA');
        callbackResult(this.#core.query(h, t), callback);
    }
    resolveCname(host: string, callback: Function): void {
        validateFunction(callback, 'callback');
        const [h, t] = validateQuery(host, 'CNAME');
        callbackResult(this.#core.query(h, t), callback);
    }
    resolveMx(host: string, callback: Function): void {
        validateFunction(callback, 'callback');
        const [h, t] = validateQuery(host, 'MX');
        callbackResult(this.#core.query(h, t), callback);
    }
    resolveNaptr(host: string, callback: Function): void {
        validateFunction(callback, 'callback');
        const [h, t] = validateQuery(host, 'NAPTR');
        callbackResult(this.#core.query(h, t), callback);
    }
    resolveNs(host: string, callback: Function): void {
        validateFunction(callback, 'callback');
        const [h, t] = validateQuery(host, 'NS');
        callbackResult(this.#core.query(h, t), callback);
    }
    resolvePtr(host: string, callback: Function): void {
        validateFunction(callback, 'callback');
        const [h, t] = validateQuery(host, 'PTR');
        callbackResult(this.#core.query(h, t), callback);
    }
    resolveSoa(host: string, callback: Function): void {
        validateFunction(callback, 'callback');
        const [h, t] = validateQuery(host, 'SOA');
        callbackResult(this.#core.query(h, t), callback);
    }
    resolveSrv(host: string, callback: Function): void {
        validateFunction(callback, 'callback');
        const [h, t] = validateQuery(host, 'SRV');
        callbackResult(this.#core.query(h, t), callback);
    }
    resolveTlsa(host: string, callback: Function): void {
        validateFunction(callback, 'callback');
        const [h, t] = validateQuery(host, 'TLSA');
        callbackResult(this.#core.query(h, t), callback);
    }
    resolveTxt(host: string, callback: Function): void {
        validateFunction(callback, 'callback');
        const [h, t] = validateQuery(host, 'TXT');
        callbackResult(this.#core.query(h, t), callback);
    }
}
export function lookup(host: string, options: any, callback?: Function): void {
    if (typeof options === 'function') {
        callback = options;
        options = undefined;
    }
    validateFunction(callback, 'callback');
    const o = lookupArgs(host, options);
    callbackResult(lookupPrepared(o), callback!, o.all ? 'lookupAll' : 'lookup');
}
export function lookupService(address: string, port: number, callback: Function): void {
    validateFunction(callback, 'callback');
    callbackResult(servicePrepared(...serviceArgs(address, port)), callback, 'service');
}
export function getServers() {
    return shared.getServers();
}
export function setServers(servers: string[]) {
    shared.setServers(servers);
}
export function resolve(host: string, type: string | Function, callback?: Function): void {
    if (typeof type === 'function') {
        callback = type;
        type = 'A';
    }
    validateFunction(callback, 'callback');
    const [h, t] = validateQuery(host, type);
    callbackResult(shared.query(h, t), callback!);
}
export function reverse(ip: string, callback: Function): void {
    validateFunction(callback, 'callback');
    callbackResult(shared.reverse(ip), callback);
}
export function resolve4(host: string, options: any, callback?: Function): void {
    if (typeof options === 'function') {
        callback = options;
        options = undefined;
    }
    validateFunction(callback, 'callback');
    const [h, t] = validateQuery(host, 'A');
    callbackResult(shared.query(h, t, ttlOption(options)), callback!);
}
export function resolve6(host: string, options: any, callback?: Function): void {
    if (typeof options === 'function') {
        callback = options;
        options = undefined;
    }
    validateFunction(callback, 'callback');
    const [h, t] = validateQuery(host, 'AAAA');
    callbackResult(shared.query(h, t, ttlOption(options)), callback!);
}
export function resolveAny(host: string, callback: Function): void {
    validateFunction(callback, 'callback');
    const [h, t] = validateQuery(host, 'ANY');
    callbackResult(shared.query(h, t), callback);
}
export function resolveCaa(host: string, callback: Function): void {
    validateFunction(callback, 'callback');
    const [h, t] = validateQuery(host, 'CAA');
    callbackResult(shared.query(h, t), callback);
}
export function resolveCname(host: string, callback: Function): void {
    validateFunction(callback, 'callback');
    const [h, t] = validateQuery(host, 'CNAME');
    callbackResult(shared.query(h, t), callback);
}
export function resolveMx(host: string, callback: Function): void {
    validateFunction(callback, 'callback');
    const [h, t] = validateQuery(host, 'MX');
    callbackResult(shared.query(h, t), callback);
}
export function resolveNaptr(host: string, callback: Function): void {
    validateFunction(callback, 'callback');
    const [h, t] = validateQuery(host, 'NAPTR');
    callbackResult(shared.query(h, t), callback);
}
export function resolveNs(host: string, callback: Function): void {
    validateFunction(callback, 'callback');
    const [h, t] = validateQuery(host, 'NS');
    callbackResult(shared.query(h, t), callback);
}
export function resolvePtr(host: string, callback: Function): void {
    validateFunction(callback, 'callback');
    const [h, t] = validateQuery(host, 'PTR');
    callbackResult(shared.query(h, t), callback);
}
export function resolveSoa(host: string, callback: Function): void {
    validateFunction(callback, 'callback');
    const [h, t] = validateQuery(host, 'SOA');
    callbackResult(shared.query(h, t), callback);
}
export function resolveSrv(host: string, callback: Function): void {
    validateFunction(callback, 'callback');
    const [h, t] = validateQuery(host, 'SRV');
    callbackResult(shared.query(h, t), callback);
}
export function resolveTlsa(host: string, callback: Function): void {
    validateFunction(callback, 'callback');
    const [h, t] = validateQuery(host, 'TLSA');
    callbackResult(shared.query(h, t), callback);
}
export function resolveTxt(host: string, callback: Function): void {
    validateFunction(callback, 'callback');
    const [h, t] = validateQuery(host, 'TXT');
    callbackResult(shared.query(h, t), callback);
}
customPromisify(lookup, promises.lookup);
customPromisify(lookupService, promises.lookupService);
export default {
    ...constants,
    Resolver,
    lookup,
    lookupService,
    getServers,
    setServers,
    setDefaultResultOrder,
    getDefaultResultOrder,
    resolve,
    reverse,
    resolve4,
    resolve6,
    resolveAny,
    resolveCaa,
    resolveCname,
    resolveMx,
    resolveNaptr,
    resolveNs,
    resolvePtr,
    resolveSoa,
    resolveSrv,
    resolveTlsa,
    resolveTxt,
    promises,
};
