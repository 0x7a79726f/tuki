declare module 'tuki:http/ops' {
    export function serverBind(
        hostname: string,
        port: number,
        maxConnections: number,
        tls: unknown | null,
        tlsTimeout: number,
        version: number,
    ): [unknown, string, number];
    export function parseHead(
        data: Uint8Array,
        response: boolean,
    ): undefined | [number, number, string, string, string[]];
    export function statusCodes(): string[];
    export function encodeHead(target: Uint8Array, head: string): void;
    export function h2Connect(
        host: string,
        port: number,
        tls: unknown,
        name: string,
        timeout: number,
    ): Promise<[unknown, Promise<void>]>;
    export function h2Request(
        session: unknown,
        method: string,
        url: string,
        pairs: string[],
        endStream: boolean,
    ): [unknown, Promise<[number, string[], unknown]>];
    export function h2Close(session: unknown, force: boolean): void;
    export function h2Ref(session: unknown, referenced: boolean): void;
    /** Exchanges for the fetch server: ticket, method, URL and body handle. */
    export type FetchExchange = [unknown, string, string, unknown];
    export function serverRun(
        handle: unknown,
        onExchange?: (exchange: FetchExchange) => void,
    ): Promise<void>;
    export function serverNext(
        handle: unknown,
    ): Promise<
        | undefined
        | [
              unknown,
              string,
              string,
              string[],
              string[],
              unknown,
              string,
              number,
              'IPv4' | 'IPv6',
              number,
          ]
    >;
    export function requestHeaders(ticket: unknown): [string[], string[]];
    export function requestPeer(ticket: unknown): [string, number, 'IPv4' | 'IPv6'];
    export function serverStop(handle: unknown, force: boolean): void;
    export function serverRef(handle: unknown, referenced: boolean): void;
    export function serverPending(handle: unknown): number;
    export function requestDone(ticket: unknown): Promise<boolean>;
    export function requestStatus(ticket: unknown): boolean | undefined;
    export function serverUpgrade(
        ticket: unknown,
        callback: (event: import('tuki:fetch/ops').WebSocketEvent) => void,
        names: string[],
        values: string[],
        settings: [number, number, number, number],
    ): unknown | undefined;
    export function serverRespond(
        ticket: unknown,
        status: number,
        names: string[],
        values: string[],
        hasBody: boolean,
        fixed?: string | Uint8Array,
    ): unknown;
    export function requestFail(ticket: unknown): void;
}
