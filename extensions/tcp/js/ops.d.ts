declare module 'tuki:tcp/ops' {
    export type Address = [string, number, 'IPv4' | 'IPv6'];
    export interface TLSInfo {
        protocol: string;
        cipher: string;
        alpn?: string;
        servername: string;
        authorized: boolean;
        resumed: boolean;
        peerCertificate?: Uint8Array;
    }
    export type Connection = [unknown, Address, Address, TLSInfo?];
    export type Listener = [unknown, Address];
    // Unix domain sockets have no IP addresses. A pipe server reports its path instead.
    export type PipeConnection = [unknown, undefined, undefined];
    export type PipeListener = [unknown, string];
    export type Outcome<T> = [T, null] | [undefined, [string, number | undefined, string]];
    export function tcpTlsUpgrade(
        handle: unknown,
        config: unknown,
        servername: string,
        timeout: number,
        prefix: Uint8Array,
    ): Promise<Outcome<Connection>>;
    export function tcpCancelRead(handle: unknown): void;
    export function tcpBind(hostname: string, port: number): Outcome<Listener>;
    export function tcpConnect(hostname: string, port: number): Promise<Outcome<Connection>>;
    export function tcpBindOptions(
        hostname: string,
        port: number,
        backlog: number,
        ipv6Only: boolean,
        reusePort: boolean,
    ): Promise<Outcome<Listener>>;
    export function tcpConnectStart(
        hostname: string,
        port: number,
        local: string,
        localPort: number,
        family: number,
        referenced: boolean,
        attemptTimeout: number,
    ): [unknown, Promise<Outcome<Connection | undefined>>];
    export function tcpBindPath(
        path: string,
        backlog: number,
        readableAll: boolean,
        writableAll: boolean,
    ): Promise<Outcome<PipeListener>>;
    export function tcpConnectPathStart(
        path: string,
        referenced: boolean,
    ): [unknown, Promise<Outcome<PipeConnection | undefined>>];
    export function tcpConnectCancel(handle: unknown): void;
    export function tcpConnectRef(handle: unknown, referenced: boolean): void;
    export function tcpAccept(
        handle: unknown,
    ): Promise<Outcome<Connection | PipeConnection | undefined>>;
    export function tcpListenerClose(handle: unknown): void;
    export function tcpListenerRef(handle: unknown, referenced: boolean): void;
    export function tcpHold(handle: unknown): void;
    export function tcpSocketRef(handle: unknown, referenced: boolean): void;
    export function tcpRead(
        handle: unknown,
        size: number,
    ): Promise<Outcome<Uint8Array | undefined>>;
    export type ReadEvent = Uint8Array | undefined | [string, number | undefined, string];
    export function tcpReadOpen(handle: unknown, callback: (event: ReadEvent) => void): void;
    export function tcpReadStart(handle: unknown): void;
    export function tcpReadStop(handle: unknown): Promise<void>;
    export function tcpWrite(
        handle: unknown,
        data: Uint8Array,
    ): number | [string, number | undefined, string];
    export function tcpWritable(handle: unknown): Promise<Outcome<boolean>>;
    export function tcpShutdown(handle: unknown): Promise<Outcome<boolean>>;
    export function tcpClose(handle: unknown): void;
    export function tcpNoDelay(handle: unknown, enabled: boolean): Outcome<boolean>;
    export function tcpKeepAlive(
        handle: unknown,
        enabled: boolean,
        delayMs: number,
    ): Outcome<boolean>;
}
