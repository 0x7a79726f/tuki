declare module 'tuki:fetch/ops' {
    export type WebSocketEvent =
        | ['open', string]
        | ['message', string | Uint8Array]
        | ['ping' | 'pong', Uint8Array]
        | ['drain']
        | ['close', number, string, boolean];
    export function websocketConnect(
        url: string,
        protocols: string[],
        callback: (event: WebSocketEvent) => void,
    ): unknown;
    export function websocketSend(socket: unknown, data: string | Uint8Array): number;
    export function websocketControl(
        socket: unknown,
        data: string | Uint8Array,
        ping: boolean,
    ): number;
    export function websocketBuffered(socket: unknown): number;
    export function websocketClose(socket: unknown, code: number, reason: string): void;
    export function websocketPause(socket: unknown, paused: boolean): void;
    export function websocketAbort(socket: unknown): void;
    export function fetchMarkUncloneable(object: object): void;
    export function fetchAbortHandle(): unknown;
    export function fetchAbort(handle: unknown): void;
    export function fetchSend(
        handle: unknown,
        url: string,
        method: string,
        headers: string[],
        body: Uint8Array | null,
        options: { replayable: boolean; redirect: string; tls?: unknown; tlsTimeout?: number },
    ): Promise<[number, string, string[], string[], string[], unknown | null]>;
    export function multipartBoundary(): string;
    /**
     * Parse a multipart/form-data body from a Uint8Array or a blob handle. Each entry is
     * four values: name, filename or null, content type or null, and a string value or a
     * blob handle for files. Returns null when the body is malformed.
     */
    export function multipartParse(body: unknown, boundary: string): unknown[] | null;
}
