// HTTP/1 message framing over an existing Node socket. Head parsing is native.
import { Buffer } from 'node:buffer';
import { primordials } from 'tuki:core/primordials';
import { parseHead, serializeHead } from 'tuki:http/ops';

const {
    ArrayPrototypeIncludes,
    ArrayPrototypePush,
    ObjectHasOwn,
    RegExpPrototypeExec,
    StringPrototypeToLowerCase,
} = primordials;
const headerNamePattern = /^[!#$%&'*+\-.^_\x60|~0-9A-Za-z]+$/;
const invalidHeaderValuePattern = /[^\t\x20-\x7e\x80-\xff]/;
const decimalPattern = /^[0-9]+$/;
const hexPattern = /^[0-9a-fA-F]+$/;

export const maxHeaderSize = 16 * 1024;
export function httpError(code: string, message: string): Error {
    const error: any = new Error(message);
    error.code = code;
    return error;
}
export function validateHeaderName(name: string): void {
    if (typeof name !== 'string' || RegExpPrototypeExec(headerNamePattern, name) === null)
        throw httpError('ERR_INVALID_HTTP_TOKEN', 'Invalid HTTP header name: ' + name);
}
export function validateHeaderValue(name: string, value: any): void {
    if (value === undefined)
        throw httpError('ERR_HTTP_INVALID_HEADER_VALUE', 'Invalid value for header ' + name);
    if (RegExpPrototypeExec(invalidHeaderValuePattern, String(value)) !== null)
        throw httpError('ERR_INVALID_CHAR', 'Invalid character in header ' + name);
}
// Node joins repeated headers with ", " except for these, where it keeps the first value.
const singleValueHeaders = [
    'age',
    'authorization',
    'content-length',
    'content-type',
    'etag',
    'expires',
    'from',
    'host',
    'if-modified-since',
    'if-unmodified-since',
    'last-modified',
    'location',
    'max-forwards',
    'proxy-authorization',
    'referer',
    'retry-after',
    'server',
    'user-agent',
];

/**
 * `message.headers`. Like Node, this is an ordinary object, so code may call
 * `headers.hasOwnProperty()`. Names that match Object.prototype members are stored as own
 * properties, and a `__proto__` header is dropped.
 */
export function headerObject(pairs: string[]): any {
    const result = {};

    for (let index = 0; index < pairs.length; index += 2) {
        const name = StringPrototypeToLowerCase(pairs[index]);
        const value = pairs[index + 1];

        if (name === '__proto__') {
            continue;
        }

        if (!ObjectHasOwn(result, name)) {
            result[name] = name === 'set-cookie' ? [value] : value;
        } else if (name === 'set-cookie') {
            ArrayPrototypePush(result[name], value);
        } else if (name === 'cookie') {
            result[name] += '; ' + value;
        } else if (!ArrayPrototypeIncludes(singleValueHeaders, name)) {
            result[name] += ', ' + value;
        }
    }

    return result;
}
export function tokens(value: any): string[] {
    if (value === undefined || value === null || value === '') return [];
    return String(value ?? '')
        .toLowerCase()
        .split(',')
        .map((x) => x.trim());
}
export function framing(pairs: string[]): { chunked: boolean; length: number | undefined } {
    let length: number | undefined;
    let chunked = false;
    for (let i = 0; i < pairs.length; i += 2) {
        const name = pairs[i].toLowerCase(),
            value = pairs[i + 1].trim();
        if (name === 'content-length') {
            if (
                length !== undefined ||
                RegExpPrototypeExec(decimalPattern, value) === null ||
                !Number.isSafeInteger(Number(value))
            )
                throw httpError(
                    'HPE_UNEXPECTED_CONTENT_LENGTH',
                    'Invalid or duplicate Content-Length',
                );
            length = Number(value);
        }
        if (name === 'transfer-encoding') {
            if (chunked || value.toLowerCase() !== 'chunked')
                throw httpError('HPE_INVALID_TRANSFER_ENCODING', 'Unsupported Transfer-Encoding');
            chunked = true;
        }
    }
    if (chunked && length !== undefined)
        throw httpError(
            'HPE_UNEXPECTED_CONTENT_LENGTH',
            'Transfer-Encoding conflicts with Content-Length',
        );
    return { chunked, length };
}
export type Head = {
    version: string;
    first: string;
    second: string;
    pairs: string[];
    headers: any;
};
type Body = { message: any; mode: 'none' | 'length' | 'chunked' | 'eof'; length?: number };

export class Parser {
    private buffer = Buffer.alloc(0);
    private mode = 'head';
    private remaining = 0;
    private body: any;
    private stopped = false;
    private blocked = false;
    private pumping = false;
    private eof = false;
    private onData = (bytes: any) => {
        if (this.stopped) return;
        this.buffer = this.buffer.length === 0 ? bytes : Buffer.concat([this.buffer, bytes]);
        this.pump();
    };
    private onEnd = () => {
        this.eof = true;
        this.pump();
    };
    constructor(
        private socket: any,
        private response: boolean,
        private onHead: (head: Head, parser: Parser) => Body | null,
        private onComplete: () => void,
        private onError: (error: any) => void,
        private limit = maxHeaderSize,
    ) {
        socket.on('data', this.onData);
        socket.on('end', this.onEnd);
    }
    detach(): any {
        this.stopped = true;
        this.socket.removeListener('data', this.onData);
        this.socket.removeListener('end', this.onEnd);
        const head = this.buffer;
        this.buffer = Buffer.alloc(0);
        return head;
    }
    pause(): void {
        this.blocked = true;
        this.socket.pause();
    }
    resume(): void {
        if (this.stopped) return;
        this.blocked = false;
        this.pump();
        if (!this.blocked && !this.stopped) this.socket.resume();
    }
    private consume(n: number): any {
        const bytes = this.buffer.subarray(0, n);
        this.buffer = this.buffer.subarray(n);
        return bytes;
    }
    private push(n: number): void {
        if (n === 0) return;
        if (!this.body.push(this.consume(n))) {
            this.blocked = true;
            this.socket.pause();
        }
    }
    private complete(): void {
        const message = this.body;
        this.body = undefined;
        this.mode = 'head';
        this.remaining = 0;
        message.complete = true;
        message.push(null);
        this.onComplete();
    }
    private pump(): void {
        if (this.pumping || this.stopped || this.blocked) return;
        this.pumping = true;
        try {
            while (!this.stopped && !this.blocked) {
                if (this.mode === 'head') {
                    if (this.buffer.length === 0) break;
                    // Limit bytes passed to the native parser, including on partial heads.
                    const parsed = parseHead(
                        this.buffer.length <= this.limit + 1
                            ? this.buffer
                            : this.buffer.subarray(0, this.limit + 1),
                        this.response,
                    );
                    if (parsed === undefined) {
                        if (this.buffer.length > this.limit)
                            throw httpError('HPE_HEADER_OVERFLOW', 'HTTP header too large');
                        break;
                    }
                    const [offset, version, first, second, pairs] = parsed;
                    if (offset > this.limit)
                        throw httpError('HPE_HEADER_OVERFLOW', 'HTTP header too large');
                    this.consume(offset);
                    const result = this.onHead(
                        {
                            version: '1.' + version,
                            first,
                            second,
                            pairs,
                            headers: headerObject(pairs),
                        },
                        this,
                    );
                    if (this.stopped) break;
                    if (result === null) continue;
                    this.body = result.message;
                    this.mode = result.mode;
                    this.remaining = result.length ?? 0;
                    if (this.mode === 'none' || (this.mode === 'length' && this.remaining === 0))
                        this.complete();
                } else if (this.mode === 'length' || this.mode === 'chunk-data') {
                    if (this.remaining === 0) {
                        if (this.mode === 'length') this.complete();
                        else this.mode = 'chunk-crlf';
                        continue;
                    }
                    if (this.buffer.length === 0) break;
                    const n = Math.min(this.remaining, this.buffer.length, 64 * 1024);
                    this.remaining -= n;
                    this.push(n);
                } else if (this.mode === 'eof') {
                    if (!this.buffer.length) {
                        if (this.eof) this.complete();
                        break;
                    }
                    this.push(Math.min(this.buffer.length, 64 * 1024));
                } else if (this.mode === 'chunked') {
                    const end = this.buffer.indexOf('\r\n');
                    if (end < 0) {
                        if (this.buffer.length > 1024)
                            throw httpError('HPE_INVALID_CHUNK_SIZE', 'Chunk size too long');
                        break;
                    }
                    if (end > 1024)
                        throw httpError('HPE_INVALID_CHUNK_SIZE', 'Chunk size too long');
                    const line = this.consume(end + 2)
                        .subarray(0, end)
                        .toString('latin1');
                    const size = line.split(';', 1)[0];
                    const n = Number.parseInt(size, 16);
                    if (RegExpPrototypeExec(hexPattern, size) === null || !Number.isSafeInteger(n))
                        throw httpError('HPE_INVALID_CHUNK_SIZE', 'Invalid chunk size');
                    this.remaining = n;
                    this.mode = n === 0 ? 'trailers' : 'chunk-data';
                } else if (this.mode === 'chunk-crlf') {
                    if (this.buffer.length < 2) break;
                    if (this.consume(2).toString('latin1') !== '\r\n')
                        throw httpError('HPE_INVALID_CHUNK_SIZE', 'Invalid chunk terminator');
                    this.mode = 'chunked';
                } else if (this.mode === 'trailers') {
                    if (this.buffer.length >= 2 && this.buffer[0] === 13 && this.buffer[1] === 10) {
                        this.consume(2);
                        this.complete();
                        continue;
                    }
                    const end = this.buffer.indexOf('\r\n\r\n');
                    if (end < 0) {
                        if (this.buffer.length > this.limit)
                            throw httpError('HPE_HEADER_OVERFLOW', 'Trailers too large');
                        break;
                    }
                    if (end > this.limit)
                        throw httpError('HPE_HEADER_OVERFLOW', 'Trailers too large');
                    const lines = this.consume(end + 4)
                        .subarray(0, end)
                        .toString('latin1')
                        .split('\r\n');
                    const pairs: string[] = [];
                    for (const line of lines) {
                        const colon = line.indexOf(':');
                        if (colon <= 0)
                            throw httpError('HPE_INVALID_HEADER_TOKEN', 'Invalid trailer');
                        const name = line.slice(0, colon),
                            value = line.slice(colon + 1).trim();
                        validateHeaderName(name);
                        validateHeaderValue(name, value);
                        if (
                            [
                                'content-length',
                                'transfer-encoding',
                                'host',
                                'connection',
                                'upgrade',
                            ].includes(name.toLowerCase())
                        )
                            throw httpError('HPE_INVALID_HEADER_TOKEN', 'Forbidden trailer');
                        pairs.push(name, value);
                    }
                    this.body.rawTrailers = pairs;
                    this.body.trailers = headerObject(pairs);
                    this.complete();
                }
            }
            if (
                this.eof &&
                !this.stopped &&
                !this.blocked &&
                (this.mode !== 'head' || this.buffer.length !== 0)
            )
                throw httpError('HPE_INVALID_EOF_STATE', 'Unexpected end of HTTP message');
        } catch (error) {
            this.detach();
            this.onError(error);
        } finally {
            this.pumping = false;
        }
    }
}
export function headBytes(line: string, pairs: string[]): any {
    return serializeHead(line, pairs);
}
