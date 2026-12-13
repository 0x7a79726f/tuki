declare module 'tuki:node-dns/ops' {
    export function dnsConstants(): [number, number, number];
    export function dnsServers(): string[];
    export function dnsNormalizeServer(value: string): string | undefined;
    export function dnsIpFamily(value: string): number;
    export function dnsLookup(host: string, family: number, hints: number): Promise<string>;
    export function dnsLookupService(address: string, port: number): Promise<string>;
    export function dnsReverseName(address: string): string | undefined;
    export function dnsQuery(
        host: string,
        type: string,
        servers: string[],
        local4: string,
        local6: string,
        timeout: number,
        tries: number,
        maxTimeout: number,
    ): [unknown, Promise<string>];
    export function dnsCancel(handle: unknown): void;
    export function dnsPrefetch(host: string, port: number): void;
    export function dnsCacheStats(): [number, number, number, number, number, number];
}
