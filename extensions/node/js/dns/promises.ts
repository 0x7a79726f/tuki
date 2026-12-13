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
    setDefaultResultOrder,
    getDefaultResultOrder,
} from 'tuki:node-dns/core';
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
    async resolve(host: string, type = 'A') {
        const [h, t] = validateQuery(host, type);
        return this.#core.query(h, t);
    }
    async reverse(ip: string) {
        return this.#core.reverse(ip);
    }
    async resolve4(host: string, options?: { ttl?: boolean }) {
        const [h, t] = validateQuery(host, 'A');
        return this.#core.query(h, t, ttlOption(options));
    }
    async resolve6(host: string, options?: { ttl?: boolean }) {
        const [h, t] = validateQuery(host, 'AAAA');
        return this.#core.query(h, t, ttlOption(options));
    }
    async resolveAny(host: string) {
        const [h, t] = validateQuery(host, 'ANY');
        return this.#core.query(h, t);
    }
    async resolveCaa(host: string) {
        const [h, t] = validateQuery(host, 'CAA');
        return this.#core.query(h, t);
    }
    async resolveCname(host: string) {
        const [h, t] = validateQuery(host, 'CNAME');
        return this.#core.query(h, t);
    }
    async resolveMx(host: string) {
        const [h, t] = validateQuery(host, 'MX');
        return this.#core.query(h, t);
    }
    async resolveNaptr(host: string) {
        const [h, t] = validateQuery(host, 'NAPTR');
        return this.#core.query(h, t);
    }
    async resolveNs(host: string) {
        const [h, t] = validateQuery(host, 'NS');
        return this.#core.query(h, t);
    }
    async resolvePtr(host: string) {
        const [h, t] = validateQuery(host, 'PTR');
        return this.#core.query(h, t);
    }
    async resolveSoa(host: string) {
        const [h, t] = validateQuery(host, 'SOA');
        return this.#core.query(h, t);
    }
    async resolveSrv(host: string) {
        const [h, t] = validateQuery(host, 'SRV');
        return this.#core.query(h, t);
    }
    async resolveTlsa(host: string) {
        const [h, t] = validateQuery(host, 'TLSA');
        return this.#core.query(h, t);
    }
    async resolveTxt(host: string) {
        const [h, t] = validateQuery(host, 'TXT');
        return this.#core.query(h, t);
    }
}
export async function lookup(host: string, options?: any) {
    return lookupPrepared(lookupArgs(host, options));
}
export async function lookupService(address: string, port: number) {
    return servicePrepared(...serviceArgs(address, port));
}
export function getServers() {
    return shared.getServers();
}
export function setServers(servers: string[]) {
    shared.setServers(servers);
}
export async function resolve(host: string, type = 'A') {
    const [h, t] = validateQuery(host, type);
    return shared.query(h, t);
}
export async function reverse(ip: string) {
    return shared.reverse(ip);
}
export async function resolve4(host: string, options?: { ttl?: boolean }) {
    const [h, t] = validateQuery(host, 'A');
    return shared.query(h, t, ttlOption(options));
}
export async function resolve6(host: string, options?: { ttl?: boolean }) {
    const [h, t] = validateQuery(host, 'AAAA');
    return shared.query(h, t, ttlOption(options));
}
export async function resolveAny(host: string) {
    const [h, t] = validateQuery(host, 'ANY');
    return shared.query(h, t);
}
export async function resolveCaa(host: string) {
    const [h, t] = validateQuery(host, 'CAA');
    return shared.query(h, t);
}
export async function resolveCname(host: string) {
    const [h, t] = validateQuery(host, 'CNAME');
    return shared.query(h, t);
}
export async function resolveMx(host: string) {
    const [h, t] = validateQuery(host, 'MX');
    return shared.query(h, t);
}
export async function resolveNaptr(host: string) {
    const [h, t] = validateQuery(host, 'NAPTR');
    return shared.query(h, t);
}
export async function resolveNs(host: string) {
    const [h, t] = validateQuery(host, 'NS');
    return shared.query(h, t);
}
export async function resolvePtr(host: string) {
    const [h, t] = validateQuery(host, 'PTR');
    return shared.query(h, t);
}
export async function resolveSoa(host: string) {
    const [h, t] = validateQuery(host, 'SOA');
    return shared.query(h, t);
}
export async function resolveSrv(host: string) {
    const [h, t] = validateQuery(host, 'SRV');
    return shared.query(h, t);
}
export async function resolveTlsa(host: string) {
    const [h, t] = validateQuery(host, 'TLSA');
    return shared.query(h, t);
}
export async function resolveTxt(host: string) {
    const [h, t] = validateQuery(host, 'TXT');
    return shared.query(h, t);
}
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
};
