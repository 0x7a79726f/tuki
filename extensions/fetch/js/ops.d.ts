declare module 'tuki:fetch/ops' {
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
