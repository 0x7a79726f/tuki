import net from 'node:net';
import tls from 'node:tls';
import { Buffer } from 'node:buffer';
import { Readable, Writable } from 'node:stream';
import { enumerableMethods } from 'tuki:node-stream/core';
import { EventEmitter } from 'node:events';
import { URL } from 'node:url';
import { nextTick } from 'node:process';
import { primordials } from 'tuki:core/primordials';
import { statusCodes } from 'tuki:http/ops';
import {
    Parser,
    headBytes,
    framing,
    tokens,
    httpError,
    validateHeaderName,
    validateHeaderValue,
    maxHeaderSize,
} from 'tuki:node-http/wire';
import type { Head } from 'tuki:node-http/wire';
export { validateHeaderName, validateHeaderValue, maxHeaderSize };

const {
    TypedArrayByteLength,
    TypedArrayTag,
    Date,
    DateNow,
    DatePrototypeToUTCString,
    MathFloor,
    Map,
    MapPrototypeGet,
    MapPrototypeSet,
    MapPrototypeHas,
    MapPrototypeDelete,
    MapPrototypeEntries,
    MapIteratorPrototypeNext,
} = primordials;

export const STATUS_CODES: Record<string, string> = {};
const codes = statusCodes();
for (let i = 0; i < codes.length; i += 2) STATUS_CODES[codes[i]] = codes[i + 1];
export const METHODS = [
    'ACL',
    'BIND',
    'CHECKOUT',
    'CONNECT',
    'COPY',
    'DELETE',
    'GET',
    'HEAD',
    'LINK',
    'LOCK',
    'M-SEARCH',
    'MERGE',
    'MKACTIVITY',
    'MKCALENDAR',
    'MKCOL',
    'MKWORKSPACE',
    'MOVE',
    'NOTIFY',
    'OPTIONS',
    'PATCH',
    'POST',
    'PRI',
    'PROPFIND',
    'PROPPATCH',
    'PURGE',
    'PUT',
    'QUERY',
    'REBIND',
    'REPORT',
    'SEARCH',
    'SOURCE',
    'SUBSCRIBE',
    'TRACE',
    'UNBIND',
    'UNLINK',
    'UNLOCK',
    'UNSUBSCRIBE',
];
const Emitter = EventEmitter as any;
const noop = () => {};
let dateSecond = -1;
let dateValue = '';
function responseDate(): string {
    const second = MathFloor(DateNow() / 1000);
    if (second !== dateSecond) {
        dateSecond = second;
        dateValue = DatePrototypeToUTCString(new Date(second * 1000));
    }
    return dateValue;
}
const asError = (error: any) => (error instanceof Error ? error : new Error(String(error)));

export class IncomingMessage extends Readable {
    socket: any;
    connection: any;
    httpVersion = '1.1';
    httpVersionMajor = 1;
    httpVersionMinor = 1;
    complete = false;
    aborted = false;
    headers: any = {};
    rawHeaders: string[] = [];
    trailers: any = {};
    rawTrailers: string[] = [];
    method: string | undefined;
    url: string | undefined;
    statusCode: number | undefined;
    statusMessage: string | undefined;
    _resume: () => void = noop;
    constructor(socket: any) {
        super({ autoDestroy: false });
        this.socket = this.connection = socket;
    }
    _read() {
        this._resume();
    }
    setTimeout(ms: number, callback?: Function): this {
        if (callback) this.on('timeout', callback);
        this.socket?.setTimeout?.(ms, () => this.emit('timeout'));
        return this;
    }
    _destroy(error: any, callback: Function) {
        if (!this.complete) {
            this.aborted = true;
            this.emit('aborted');
            this.socket?.destroy?.();
        }
        callback(error);
    }
}
function incoming(
    socket: any,
    head: Head,
    response: boolean,
    Constructor = IncomingMessage,
): IncomingMessage {
    const req = new Constructor(socket);
    req.rawHeaders = head.pairs;
    req.headers = head.headers;
    req.httpVersion = head.version;
    req.httpVersionMinor = Number(head.version.slice(2));
    if (response) {
        req.statusCode = Number(head.first);
        req.statusMessage = head.second;
    } else {
        req.method = head.first;
        req.url = head.second;
    }
    return req;
}

export class OutgoingMessage extends Writable {
    socket: any = null;
    connection: any = null;
    headersSent = false;
    finished = false;
    sendDate = false;
    shouldKeepAlive = false;
    protected headers = new Map<string, [string, any]>();
    protected chunked = false;
    protected bodyAllowed = true;
    protected expected: number | undefined;
    protected written = 0;
    protected outgoingTrailers: string[] = [];
    #renderedHead: any = null;
    #renderedHeadText: string | null = null;
    constructor() {
        super({ autoDestroy: false });
        this.on('finish', () => {
            this.finished = true;
        });
    }
    // Node's rendered header block, or null before the headers are committed.
    // Middleware such as `compression` checks it to decide whether to send headers.
    get _header(): string | null {
        if (this.#renderedHead === null) return null;

        const head = this.#renderedHead;

        this.#renderedHeadText ??= Buffer.from(
            head.buffer,
            head.byteOffset,
            head.byteLength,
        ).toString('latin1');

        return this.#renderedHeadText;
    }
    _implicitHeader(): void {
        throw httpError(
            'ERR_METHOD_NOT_IMPLEMENTED',
            'The _implicitHeader() method is not implemented',
        );
    }
    setHeader(name: string, value: any): this {
        if (this.headersSent)
            throw httpError('ERR_HTTP_HEADERS_SENT', 'Cannot set headers after they are sent');
        validateHeaderName(name);
        for (const item of Array.isArray(value) ? value : [value]) validateHeaderValue(name, item);
        MapPrototypeSet(this.headers, name.toLowerCase(), [name, value]);
        return this;
    }
    appendHeader(name: string, value: any): this {
        const previous = this.getHeader(name);
        return this.setHeader(
            name,
            previous === undefined
                ? value
                : [
                      ...(Array.isArray(previous) ? previous : [previous]),
                      ...(Array.isArray(value) ? value : [value]),
                  ],
        );
    }
    getHeader(name: string): any {
        return MapPrototypeGet(this.headers, name.toLowerCase())?.[1];
    }
    hasHeader(name: string): boolean {
        return MapPrototypeHas(this.headers, name.toLowerCase());
    }
    getHeaderNames(): string[] {
        const names: string[] = [];
        const entries = MapPrototypeEntries(this.headers);
        for (
            let entry = MapIteratorPrototypeNext(entries);
            !entry.done;
            entry = MapIteratorPrototypeNext(entries)
        ) {
            names[names.length] = entry.value[0];
        }
        return names;
    }
    getRawHeaderNames(): string[] {
        const names: string[] = [];
        const entries = MapPrototypeEntries(this.headers);
        for (
            let entry = MapIteratorPrototypeNext(entries);
            !entry.done;
            entry = MapIteratorPrototypeNext(entries)
        ) {
            names[names.length] = entry.value[1][0];
        }
        return names;
    }
    getHeaders(): any {
        const result = Object.create(null);
        const entries = MapPrototypeEntries(this.headers);
        for (
            let entry = MapIteratorPrototypeNext(entries);
            !entry.done;
            entry = MapIteratorPrototypeNext(entries)
        ) {
            result[entry.value[0]] = entry.value[1][1];
        }
        return result;
    }
    removeHeader(name: string): void {
        if (this.headersSent)
            throw httpError('ERR_HTTP_HEADERS_SENT', 'Cannot remove headers after they are sent');
        MapPrototypeDelete(this.headers, name.toLowerCase());
    }
    protected applyHeaders(headers: any): void {
        if (headers == null) return;
        if (Array.isArray(headers)) {
            if (headers.length % 2)
                throw httpError('ERR_INVALID_ARG_VALUE', 'Invalid header pairs');
            for (let i = 0; i < headers.length; i += 2)
                this.appendHeader(headers[i], headers[i + 1]);
        } else for (const name of Object.keys(headers)) this.setHeader(name, headers[name]);
    }
    protected pairs(): string[] {
        const pairs: string[] = [];
        const entries = MapPrototypeEntries(this.headers);
        for (
            let entry = MapIteratorPrototypeNext(entries);
            !entry.done;
            entry = MapIteratorPrototypeNext(entries)
        ) {
            const [name, value] = entry.value[1];
            const values = Array.isArray(value) ? value : [value];
            for (const item of values) pairs.push(name, String(item));
        }
        return pairs;
    }
    protected start(line: string, body: boolean): any {
        if (this.sendDate && !this.hasHeader('date')) this.setHeader('Date', responseDate());
        if (!this.hasHeader('connection'))
            this.setHeader('Connection', this.shouldKeepAlive ? 'keep-alive' : 'close');
        if (tokens(this.getHeader('connection')).includes('close')) this.shouldKeepAlive = false;
        if (
            body &&
            this.bodyAllowed &&
            !this.hasHeader('content-length') &&
            !this.hasHeader('transfer-encoding')
        )
            this.setHeader('Transfer-Encoding', 'chunked');
        const pairs = this.pairs();
        const { chunked, length } = framing(pairs);
        this.chunked = chunked && this.bodyAllowed;
        this.expected = this.bodyAllowed ? length : undefined;
        this.headersSent = true;
        this.#renderedHead = headBytes(line, pairs);
        return this.#renderedHead;
    }
    protected frame(chunk: any): any {
        if (!this.bodyAllowed) return Buffer.alloc(0);
        const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        this.written += bytes.length;
        if (this.expected !== undefined && this.written > this.expected)
            throw httpError('ERR_HTTP_CONTENT_LENGTH_MISMATCH', 'Content-Length exceeded');
        return this.chunked && bytes.length
            ? Buffer.concat([
                  Buffer.from(bytes.length.toString(16) + '\r\n'),
                  bytes,
                  Buffer.from('\r\n'),
              ])
            : bytes;
    }
    protected finishBytes(): any {
        if (this.expected !== undefined && this.expected !== this.written)
            throw httpError('ERR_HTTP_CONTENT_LENGTH_MISMATCH', 'Content-Length mismatch');
        if (!this.chunked) return Buffer.alloc(0);
        let text = '0\r\n';
        for (let i = 0; i < this.outgoingTrailers.length; i += 2)
            text += this.outgoingTrailers[i] + ': ' + this.outgoingTrailers[i + 1] + '\r\n';
        return Buffer.from(text + '\r\n', 'latin1');
    }
    addTrailers(headers: any): void {
        for (const name of Object.keys(headers)) {
            validateHeaderName(name);
            validateHeaderValue(name, headers[name]);
            if (
                ['content-length', 'transfer-encoding', 'connection', 'host', 'upgrade'].includes(
                    name.toLowerCase(),
                )
            )
                throw httpError('ERR_HTTP_TRAILER_INVALID', 'Invalid trailer');
            this.outgoingTrailers.push(name, String(headers[name]));
        }
    }
    setTimeout(ms: number, cb?: Function): this {
        if (cb) this.on('timeout', cb);
        this.socket?.setTimeout?.(ms, () => this.emit('timeout'));
        return this;
    }
    flushHeaders(): void {
        throw httpError('ERR_NOT_IMPLEMENTED', 'Outgoing message has no transport');
    }
}

export class ServerResponse extends OutgoingMessage {
    statusCode = 200;
    statusMessage: string | undefined;
    req: IncomingMessage;
    sendDate = true;
    private done: () => void = noop;
    private pendingHead: any = undefined;
    constructor(req: IncomingMessage) {
        super();
        this.req = req;
        this.socket = this.connection = req.socket;
        const connection = tokens(req.headers.connection);
        this.shouldKeepAlive =
            req.httpVersion === '1.1'
                ? !connection.includes('close')
                : connection.includes('keep-alive');
    }
    _onDone(done: () => void) {
        this.done = done;
    }
    _implicitHeader(): void {
        this.writeHead(this.statusCode);
    }
    writeHead(code: number, message?: any, headers?: any): this {
        if (this.headersSent) throw httpError('ERR_HTTP_HEADERS_SENT', 'Headers already sent');
        if (!Number.isInteger(code) || code < 100 || code > 999)
            throw httpError('ERR_HTTP_INVALID_STATUS_CODE', 'Invalid status code');
        this.statusCode = code;
        if (typeof message === 'string') this.statusMessage = message;
        else headers = message;
        this.applyHeaders(headers);
        // Commit the headers now, but coalesce them with the first body write.
        // Explicit flushHeaders() still sends them immediately.
        this.pendingHead = this.head(true);
        return this;
    }
    private head(body: boolean): any {
        this.bodyAllowed =
            this.req.method !== 'HEAD' &&
            this.statusCode >= 200 &&
            ![204, 304].includes(this.statusCode);
        const reason = this.statusMessage ?? STATUS_CODES[this.statusCode] ?? 'unknown';
        validateHeaderValue('statusMessage', reason);
        return this.start('HTTP/1.1 ' + this.statusCode + ' ' + reason, body);
    }
    private takeHead(body: boolean): any {
        if (!this.headersSent) return this.head(body);
        const head = this.pendingHead;
        this.pendingHead = undefined;
        return head;
    }
    flushHeaders(): void {
        const head = this.takeHead(true);
        if (head !== undefined) this.socket.write(head);
    }
    end(chunk?: any, encoding?: any, callback?: any): this {
        if (
            !this.headersSent &&
            !this.writableEnded &&
            this.writableLength === 0 &&
            !this.hasHeader('content-length') &&
            !this.hasHeader('transfer-encoding') &&
            this.statusCode !== 204 &&
            this.statusCode !== 304 &&
            (typeof chunk === 'string' || TypedArrayTag(chunk) === 'Uint8Array')
        ) {
            // A complete response needs neither chunk framing nor a terminal
            // write. Encode strings once and pass those bytes to Writable.end.
            if (typeof chunk === 'string') {
                chunk = Buffer.from(chunk, typeof encoding === 'string' ? encoding : undefined);
            }
            this.setHeader('Content-Length', String(TypedArrayByteLength(chunk)));
        }
        return super.end(chunk, encoding, callback);
    }
    _write(chunk: any, _encoding: any, callback: any) {
        try {
            const first = this.takeHead(true);
            const bytes = this.frame(chunk);
            if (first === undefined && bytes.length === 0) callback();
            else if (first === undefined) this.socket.write(bytes, callback);
            else if (bytes.length === 0) this.socket.write(first, callback);
            else this.socket.write(Buffer.concat([first, bytes]), callback);
        } catch (error) {
            callback(error);
        }
    }
    _final(callback: any) {
        try {
            if (
                !this.headersSent &&
                !this.hasHeader('content-length') &&
                !this.hasHeader('transfer-encoding') &&
                this.statusCode !== 204 &&
                this.statusCode !== 304
            )
                this.setHeader('Content-Length', '0');
            const first = this.takeHead(false);
            const last = this.finishBytes();
            const complete = (error?: any) => {
                callback(error);
                if (!error) this.done();
            };
            // _final runs after earlier writes have completed. Fixed-length
            // responses need no terminal frame or empty socket write.
            if (first === undefined && last.length === 0) complete();
            else if (first === undefined) this.socket.write(last, complete);
            else if (last.length === 0) this.socket.write(first, complete);
            else this.socket.write(Buffer.concat([first, last]), complete);
        } catch (error) {
            callback(error);
        }
    }
    writeContinue(callback?: Function) {
        this.socket.write('HTTP/1.1 100 Continue\r\n\r\n', callback);
    }
    writeProcessing() {
        this.socket.write('HTTP/1.1 102 Processing\r\n\r\n');
    }
    _destroy(error: any, callback: Function) {
        this.socket?.destroy();
        callback(error);
    }
}

export function setupServer(server: any, opts: any, listener?: Function, secure = false): void {
    if (listener) server.on('request', listener);
    server.timeout = 0;
    server.headersTimeout = opts.headersTimeout ?? 60000;
    server.requestTimeout = opts.requestTimeout ?? 300000;
    server.keepAliveTimeout = opts.keepAliveTimeout ?? 5000;
    const sockets = new Set<any>();
    const idleSockets = new Set<any>();
    let closing = false;
    const close = server.close;
    server.close = function (callback?: Function) {
        closing = true;
        const result = close.call(this, callback);
        this.closeIdleConnections();
        return result;
    };
    server.on('listening', () => {
        closing = false;
    });
    server.closeAllConnections = () => {
        for (const socket of sockets) socket.destroy();
    };
    server.closeIdleConnections = () => {
        for (const socket of idleSockets) socket.destroy();
    };
    server.setTimeout = (ms: number, cb?: Function) => {
        server.timeout = ms;
        if (cb) server.on('timeout', cb);
        return server;
    };
    server.on(secure ? 'secureConnection' : 'connection', (socket: any) => {
        sockets.add(socket);
        // TCP_NODELAY is an optional transport optimization. An accepted peer
        // can disconnect before JS receives it; some platforms reject the
        // socket option in that state. Never let setsockopt failure escape the
        // HTTP connection listener and terminate the entire accept loop.
        try {
            socket.setNoDelay(opts.noDelay !== false);
        } catch (error) {
            if (
                !(error instanceof Error) ||
                !('syscall' in error) ||
                error.syscall !== 'setsockopt'
            )
                throw error;
        }
        socket.once('close', () => {
            sockets.delete(socket);
            idleSockets.delete(socket);
        });
        socket.on('timeout', () => {
            if (idleSockets.has(socket) || !server.emit('timeout', socket)) socket.destroy();
        });
        if (server.timeout) socket.setTimeout(server.timeout);
        let current: IncomingMessage | undefined;
        let activeResponse: ServerResponse | undefined;
        let responseComplete = false;
        let responded = false;
        let parser: Parser;
        const finishExchange = () => {
            if (!current?.complete || !responseComplete || activeResponse === undefined) return;
            if (!activeResponse.shouldKeepAlive || closing || socket.readableEnded) {
                parser.detach();
                socket.resume();
                socket.end();
                return;
            }
            current = undefined;
            activeResponse = undefined;
            responseComplete = false;
            responded = false;
            idleSockets.add(socket);
            socket.setTimeout(server.keepAliveTimeout);
            parser.resume();
        };
        const fail = (error: any) => {
            current?.destroy();
            if (!server.emit('clientError', asError(error), socket)) {
                if (socket.writable && !responded)
                    socket.end(
                        'HTTP/1.1 400 Bad Request\r\nConnection: close\r\nContent-Length: 0\r\n\r\n',
                    );
                else socket.destroy();
            }
        };
        const socketError = (error: any) => fail(error);
        socket.on('error', socketError);
        parser = new Parser(
            socket,
            false,
            (head, p) => {
                if (current)
                    throw httpError('HPE_INVALID_CONSTANT', 'HTTP pipelining is not supported');
                const frame = framing(head.pairs);
                let hostSeen = false;
                for (let i = 0; i < head.pairs.length; i += 2) {
                    if (head.pairs[i].toLowerCase() !== 'host') continue;
                    if (hostSeen)
                        throw httpError('HPE_INVALID_HEADER_TOKEN', 'Duplicate Host header');
                    hostSeen = true;
                }
                const req = incoming(socket, head, false, opts.IncomingMessage ?? IncomingMessage);
                idleSockets.delete(socket);
                socket.setTimeout(server.timeout);
                current = req;
                req._resume = () => {
                    if (current === req && !req.complete) p.resume();
                };
                const upgrade =
                    tokens(head.headers.connection).includes('upgrade') && !!head.headers.upgrade;
                if (req.method === 'CONNECT' || (upgrade && server.listenerCount('upgrade') > 0)) {
                    req.complete = true;
                    const rest = p.detach();
                    socket.removeListener('error', socketError);
                    sockets.delete(socket);
                    const event = req.method === 'CONNECT' ? 'connect' : 'upgrade';
                    if (!server.emit(event, req, socket, rest)) socket.destroy();
                    return null;
                }
                const res = new (opts.ServerResponse ?? ServerResponse)(req);
                activeResponse = res;
                res._onDone(() => {
                    responded = true;
                    responseComplete = true;
                    // Drain an unread request body before reusing its connection.
                    if (!req.complete) req.resume();
                    finishExchange();
                });
                res.on('error', () => socket.destroy());
                if (head.headers.expect?.toLowerCase() === '100-continue') {
                    if (server.listenerCount('checkContinue'))
                        server.emit('checkContinue', req, res);
                    else {
                        res.writeContinue();
                        server.emit('request', req, res);
                    }
                } else server.emit('request', req, res);
                return {
                    message: req,
                    mode: frame.chunked
                        ? 'chunked'
                        : frame.length === undefined
                          ? 'none'
                          : 'length',
                    length: frame.length,
                };
            },
            () => {
                // The next exchange waits for both sides of the current one. It may
                // already be buffered when the response's last native write completes.
                parser.pause();
                finishExchange();
            },
            fail,
            opts.maxHeaderSize ?? maxHeaderSize,
        );
        // HTTP sockets are half-open while sending a response, not forever
        // after an idle peer has disconnected.
        socket.once('end', () => {
            if (current === undefined) {
                parser.detach();
                socket.end();
            }
        });
        socket.once('close', () => {
            parser.detach();
            if (current && !current.complete) current.destroy();
        });
    });
}
export class HttpServer extends net.Server {
    timeout: number;
    headersTimeout: number;
    requestTimeout: number;
    keepAliveTimeout: number;
    constructor(options: any = {}, listener?: Function) {
        if (typeof options === 'function') {
            listener = options;
            options = {};
        }
        super({ ...options, allowHalfOpen: true });
        setupServer(this, options, listener);
    }
}

export class Agent extends Emitter {
    defaultPort = 80;
    protocol = 'http:';
    options: any;
    keepAlive: boolean;
    maxSockets: number;
    maxFreeSockets: number;
    maxTotalSockets: number;
    sockets: any = Object.create(null);
    freeSockets: any = Object.create(null);
    requests: any = Object.create(null);
    private active = new Set<any>();
    constructor(options: any = {}) {
        super();
        this.options = { ...options };
        this.keepAlive = !!options.keepAlive;
        this.maxSockets = options.maxSockets ?? Infinity;
        this.maxFreeSockets = options.maxFreeSockets ?? 256;
        this.maxTotalSockets = options.maxTotalSockets ?? Infinity;
    }
    createConnection(opts: any, _callback?: Function): any {
        return net.connect(opts);
    }
    getName(opts: any): string {
        return (
            (opts.host ?? 'localhost') +
            ':' +
            (opts.port ?? this.defaultPort) +
            ':' +
            (opts.localAddress ?? '') +
            (opts.socketPath ? ':' + opts.socketPath : '')
        );
    }
    _track(socket: any): void {
        this.active.add(socket);
        socket.once('close', () => this.active.delete(socket));
    }
    destroy(): void {
        for (const socket of this.active) socket.destroy();
        this.active.clear();
    }
}
export const globalAgent = new Agent();

function requestOptions(input: any, options: any, protocol: string): any {
    let result: any = {};
    if (typeof input === 'string' || input instanceof URL) {
        const url = new URL(input);
        result = {
            protocol: url.protocol,
            hostname: url.hostname,
            port: url.port || undefined,
            path: url.pathname + url.search,
        };
        if (url.username || url.password)
            result.auth = decodeURIComponent(url.username) + ':' + decodeURIComponent(url.password);
    } else result = { ...input };
    if (options && typeof options === 'object') Object.assign(result, options);
    result.protocol ??= protocol;
    if (result.protocol !== protocol)
        throw httpError('ERR_INVALID_PROTOCOL', 'Protocol ' + result.protocol + ' not supported');
    result.hostname ??= result.host ?? 'localhost';
    if (result.hostname.startsWith('[') && result.hostname.endsWith(']'))
        result.hostname = result.hostname.slice(1, -1);
    result.port = Number(result.port ?? result.defaultPort ?? (protocol === 'https:' ? 443 : 80));
    result.path ??= '/';
    result.method = String(result.method ?? 'GET').toUpperCase();
    validateHeaderName(result.method);
    if (typeof result.path !== 'string' || /[^\x21-\xff]/.test(result.path))
        throw httpError('ERR_UNESCAPED_CHARACTERS', 'Invalid request path');
    return result;
}
export class ClientRequest extends OutgoingMessage {
    method: string;
    path: string;
    host: string;
    protocol: string;
    aborted = false;
    reusedSocket = false;
    res: IncomingMessage | null = null;
    agent: any;
    private ready: Promise<any>;
    private closedEmitted = false;
    private parser: Parser | undefined;
    private upgraded = false;
    private timeoutValue: number | undefined;
    private opts: any;
    constructor(
        input: any = {},
        options?: any,
        callback?: Function,
        protocol = 'http:',
        defaultAgent = globalAgent,
    ) {
        super();
        if (typeof options === 'function') {
            callback = options;
            options = undefined;
        }
        const opts = requestOptions(input, options, protocol);
        this.opts = opts;
        this.method = opts.method;
        this.path = opts.path;
        this.host = opts.hostname;
        this.protocol = protocol;
        this.agent = opts.agent === false ? undefined : (opts.agent ?? defaultAgent);
        if (this.agent?.protocol && this.agent.protocol !== protocol)
            throw httpError('ERR_INVALID_PROTOCOL', 'Agent protocol mismatch');
        this.applyHeaders(opts.headers);
        if (opts.setHost !== false && !this.hasHeader('host')) {
            const host = opts.hostname.includes(':') ? '[' + opts.hostname + ']' : opts.hostname;
            this.setHeader(
                'Host',
                host +
                    (opts.port === (opts.defaultPort ?? (protocol === 'https:' ? 443 : 80))
                        ? ''
                        : ':' + opts.port),
            );
        }
        if (opts.auth !== undefined && !this.hasHeader('authorization'))
            this.setHeader('Authorization', 'Basic ' + Buffer.from(opts.auth).toString('base64'));
        if (callback) this.once('response', callback);
        this.timeoutValue = opts.timeout;
        this.ready = new Promise((resolve, reject) =>
            nextTick(() => {
                if (this.destroyed) {
                    reject(httpError('ECONNRESET', 'Request destroyed'));
                    return;
                }
                try {
                    const connectOpts = {
                        ...this.agent?.options,
                        ...opts,
                        host: opts.hostname,
                        port: opts.port,
                        // HTTP paths are not net.connect IPC paths, but socketPath is.
                        path: opts.socketPath,
                        servername: opts.servername ?? opts.hostname,
                        ALPNProtocols: protocol === 'https:' ? ['http/1.1'] : undefined,
                    };
                    delete connectOpts.headers;
                    const attach = (socket: any) => {
                        if (this.socket) return;
                        if (this.destroyed) {
                            socket.destroy();
                            reject(httpError('ECONNRESET', 'Request destroyed'));
                            return;
                        }
                        this.socket = this.connection = socket;
                        this.agent?._track?.(socket);
                        this.attach(socket);
                        resolve(socket);
                    };
                    const factory = opts.createConnection ?? this.agent?.createConnection;
                    if (factory) {
                        const socket = factory.call(
                            this.agent,
                            connectOpts,
                            (err: any, socket: any) => {
                                if (err) reject(err);
                                else if (socket) attach(socket);
                            },
                        );
                        if (socket) attach(socket);
                    } else
                        attach(
                            protocol === 'https:'
                                ? tls.connect(connectOpts)
                                : net.connect(connectOpts),
                        );
                } catch (error) {
                    reject(error);
                }
            }),
        );
        this.ready.catch((error) => {
            if (!this.destroyed) this.destroy(asError(error));
        });
        if (opts.signal) {
            const abort = () => this.destroy(httpError('ABORT_ERR', 'Request aborted'));
            if (opts.signal.aborted) nextTick(abort);
            else {
                opts.signal.addEventListener('abort', abort, { once: true });
                this.once('close', () => opts.signal.removeEventListener('abort', abort));
            }
        }
    }
    private attach(socket: any): void {
        const fail = (error: any) => {
            if (!this.upgraded && !this.destroyed) this.destroy(asError(error));
        };
        socket.on('error', fail);
        this.parser = new Parser(
            socket,
            true,
            (head, p) => {
                const res = incoming(
                    socket,
                    head,
                    true,
                    this.opts.IncomingMessage ?? IncomingMessage,
                );
                res._resume = () => p.resume();
                const status = res.statusCode!;
                if (
                    status === 101 ||
                    (this.method === 'CONNECT' && status >= 200 && status < 300)
                ) {
                    this.upgraded = true;
                    res.complete = true;
                    const rest = p.detach();
                    socket.removeListener('error', fail);
                    this.res = res;
                    const event = status === 101 ? 'upgrade' : 'connect';
                    if (!this.emit(event, res, socket, rest)) socket.destroy();
                    this.closedEmitted = true;
                    this.emit('close');
                    return null;
                }
                if (status < 200) {
                    if (status === 100) this.emit('continue');
                    this.emit('information', {
                        statusCode: status,
                        statusMessage: res.statusMessage,
                        httpVersion: res.httpVersion,
                        headers: res.headers,
                        rawHeaders: res.rawHeaders,
                    });
                    return null;
                }
                if (this.res) throw httpError('HPE_INVALID_CONSTANT', 'Unexpected HTTP response');
                const frame = framing(head.pairs);
                this.res = res;
                if (!this.emit('response', res)) res.resume();
                return {
                    message: res,
                    mode:
                        this.method === 'HEAD' || status === 204 || status === 304
                            ? 'none'
                            : frame.chunked
                              ? 'chunked'
                              : frame.length !== undefined
                                ? 'length'
                                : 'eof',
                    length: frame.length,
                };
            },
            () => {
                this.parser?.detach();
                socket.end();
                if (!this.closedEmitted) {
                    this.closedEmitted = true;
                    this.emit('close');
                }
            },
            fail,
            this.opts.maxHeaderSize ?? maxHeaderSize,
        );
        socket.once('close', () => {
            if (this.upgraded) return;
            if (!this.res || !this.res.complete) {
                this.res?.destroy();
                fail(httpError('ECONNRESET', 'socket hang up'));
            }
        });
        if (this.timeoutValue !== undefined)
            socket.setTimeout(this.timeoutValue, () => this.emit('timeout'));
        this.emit('socket', socket);
    }
    private head(body: boolean): any {
        return this.start(this.method + ' ' + this.path + ' HTTP/1.1', body);
    }
    flushHeaders(): void {
        if (this.headersSent) return;
        const bytes = this.head(!['GET', 'HEAD', 'CONNECT'].includes(this.method));
        this.ready.then(
            (socket) => socket.write(bytes),
            (error) => this.destroy(asError(error)),
        );
    }
    _write(chunk: any, _encoding: any, callback: any) {
        this.ready
            .then((socket) => {
                const first = this.headersSent ? Buffer.alloc(0) : this.head(true);
                socket.write(Buffer.concat([first, this.frame(chunk)]), callback);
            })
            .catch(callback);
    }
    _final(callback: any) {
        this.ready
            .then((socket) => {
                if (
                    !this.headersSent &&
                    !this.hasHeader('content-length') &&
                    !this.hasHeader('transfer-encoding') &&
                    !['GET', 'HEAD', 'CONNECT'].includes(this.method)
                )
                    this.setHeader('Content-Length', '0');
                const first = this.headersSent ? Buffer.alloc(0) : this.head(false);
                socket.write(Buffer.concat([first, this.finishBytes()]), callback);
            })
            .catch(callback);
    }
    abort(): void {
        if (!this.aborted) {
            this.aborted = true;
            nextTick(() => this.emit('abort'));
            this.destroy();
        }
    }
    setTimeout(ms: number, callback?: Function): this {
        this.timeoutValue = ms;
        return super.setTimeout(ms, callback);
    }
    setNoDelay(enabled = true): void {
        this.ready.then((socket) => socket.setNoDelay(enabled), noop);
    }
    setSocketKeepAlive(enabled = true, delay = 0): void {
        this.ready.then((socket) => socket.setKeepAlive(enabled, delay), noop);
    }
    _destroy(error: any, callback: Function) {
        if (!this.upgraded) {
            this.parser?.detach();
            this.socket?.destroy();
        }
        callback(error);
    }
}

// Node lists these methods in `for...in`. Accessors such as `headersSent` stay hidden.
enumerableMethods(IncomingMessage.prototype, [
    'setTimeout',
    '_read',
    '_destroy',
    '_addHeaderLines',
    '_addHeaderLine',
    '_addHeaderLineDistinct',
    '_dumpAndCloseReadable',
    '_dump',
]);
enumerableMethods(OutgoingMessage.prototype, [
    '_isLenientHeaderValidation',
    '_renderHeaders',
    'cork',
    'uncork',
    'setTimeout',
    'destroy',
    '_send',
    '_writeRaw',
    '_storeHeader',
    'setHeader',
    'setHeaders',
    'appendHeader',
    'getHeader',
    'getHeaderNames',
    'getRawHeaderNames',
    'getHeaders',
    'hasHeader',
    'removeHeader',
    '_implicitHeader',
    'write',
    'addTrailers',
    'end',
    '_finish',
    '_flush',
    '_flushOutput',
    'flushHeaders',
    'pipe',
]);
enumerableMethods(ServerResponse.prototype, [
    '_finish',
    'assignSocket',
    'detachSocket',
    'writeInformation',
    'writeContinue',
    'writeProcessing',
    'writeEarlyHints',
    '_implicitHeader',
    'writeHead',
    'writeHeader',
]);
enumerableMethods(ClientRequest.prototype, [
    '_finish',
    '_implicitHeader',
    'abort',
    'destroy',
    'onSocket',
    '_deferToConnect',
    'setTimeout',
    'setNoDelay',
    'setSocketKeepAlive',
    'clearTimeout',
]);
