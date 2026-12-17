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
        const h = validateQuery(host, type);
        return this.#core.query(h, type);
    }
    async reverse(ip: string) {
        return this.#core.reverse(ip);
    }
    async resolve4(host: string, options?: { ttl?: boolean }) {
        const h = validateQuery(host, 'A');
        return this.#core.query(h, 'A', ttlOption(options));
    }
    async resolve6(host: string, options?: { ttl?: boolean }) {
        const h = validateQuery(host, 'AAAA');
        return this.#core.query(h, 'AAAA', ttlOption(options));
    }
    async resolveAny(host: string) {
        const h = validateQuery(host, 'ANY');
        return this.#core.query(h, 'ANY');
    }
    async resolveCaa(host: string) {
        const h = validateQuery(host, 'CAA');
        return this.#core.query(h, 'CAA');
    }
    async resolveCname(host: string) {
        const h = validateQuery(host, 'CNAME');
        return this.#core.query(h, 'CNAME');
    }
    async resolveMx(host: string) {
        const h = validateQuery(host, 'MX');
        return this.#core.query(h, 'MX');
    }
    async resolveNaptr(host: string) {
        const h = validateQuery(host, 'NAPTR');
        return this.#core.query(h, 'NAPTR');
    }
    async resolveNs(host: string) {
        const h = validateQuery(host, 'NS');
        return this.#core.query(h, 'NS');
    }
    async resolvePtr(host: string) {
        const h = validateQuery(host, 'PTR');
        return this.#core.query(h, 'PTR');
    }
    async resolveSoa(host: string) {
        const h = validateQuery(host, 'SOA');
        return this.#core.query(h, 'SOA');
    }
    async resolveSrv(host: string) {
        const h = validateQuery(host, 'SRV');
        return this.#core.query(h, 'SRV');
    }
    async resolveTlsa(host: string) {
        const h = validateQuery(host, 'TLSA');
        return this.#core.query(h, 'TLSA');
    }
    async resolveTxt(host: string) {
        const h = validateQuery(host, 'TXT');
        return this.#core.query(h, 'TXT');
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
    const h = validateQuery(host, type);
    return shared.query(h, type);
}
export async function reverse(ip: string) {
    return shared.reverse(ip);
}
export async function resolve4(host: string, options?: { ttl?: boolean }) {
    const h = validateQuery(host, 'A');
    return shared.query(h, 'A', ttlOption(options));
}
export async function resolve6(host: string, options?: { ttl?: boolean }) {
    const h = validateQuery(host, 'AAAA');
    return shared.query(h, 'AAAA', ttlOption(options));
}
export async function resolveAny(host: string) {
    const h = validateQuery(host, 'ANY');
    return shared.query(h, 'ANY');
}
export async function resolveCaa(host: string) {
    const h = validateQuery(host, 'CAA');
    return shared.query(h, 'CAA');
}
export async function resolveCname(host: string) {
    const h = validateQuery(host, 'CNAME');
    return shared.query(h, 'CNAME');
}
export async function resolveMx(host: string) {
    const h = validateQuery(host, 'MX');
    return shared.query(h, 'MX');
}
export async function resolveNaptr(host: string) {
    const h = validateQuery(host, 'NAPTR');
    return shared.query(h, 'NAPTR');
}
export async function resolveNs(host: string) {
    const h = validateQuery(host, 'NS');
    return shared.query(h, 'NS');
}
export async function resolvePtr(host: string) {
    const h = validateQuery(host, 'PTR');
    return shared.query(h, 'PTR');
}
export async function resolveSoa(host: string) {
    const h = validateQuery(host, 'SOA');
    return shared.query(h, 'SOA');
}
export async function resolveSrv(host: string) {
    const h = validateQuery(host, 'SRV');
    return shared.query(h, 'SRV');
}
export async function resolveTlsa(host: string) {
    const h = validateQuery(host, 'TLSA');
    return shared.query(h, 'TLSA');
}
export async function resolveTxt(host: string) {
    const h = validateQuery(host, 'TXT');
    return shared.query(h, 'TXT');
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
