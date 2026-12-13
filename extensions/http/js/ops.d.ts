declare module 'tuki:http/ops' {
    export function serverBind(
        hostname: string,
        port: number,
        maxConnections: number,
        tls: unknown | null,
        tlsTimeout: number,
    ): [unknown, string, number];
    export function serverRun(handle: unknown): Promise<void>;
    export function serverNext(
        handle: unknown,
    ): Promise<
        | undefined
        | [unknown, string, string, string[], string[], unknown, string, number, 'IPv4' | 'IPv6']
    >;
    export function serverStop(handle: unknown, force: boolean): void;
    export function serverRef(handle: unknown, referenced: boolean): void;
    export function serverPending(handle: unknown): number;
    export function requestDone(ticket: unknown): Promise<boolean>;
    export function serverRespond(
        ticket: unknown,
        status: number,
        headers: string[],
        hasBody: boolean,
    ): unknown;
    export function requestFail(ticket: unknown): void;
}
