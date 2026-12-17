// HTTP/2 core and compatibility APIs. Hyper owns multiplexing, HPACK and flow control.
import { primordials } from 'tuki:core/primordials';
import { EventEmitter } from 'node:events';
import { Duplex, Readable, Writable } from 'node:stream';
import { bufferFrom } from 'tuki:node/buffer';
import { URL } from 'node:url';
import { nextTick } from 'node:process';
import { prepare } from 'tuki:tls/private';
import {
    createNativeReadableStream,
    createNativeWritableStream,
    acquireDefaultReader,
    readDefaultReader,
    cancelDefaultReader,
    acquireWriter,
    writeWriter,
    closeWriter,
    abortWriter,
} from 'tuki:streams/private';
import {
    h2Connect,
    h2Request,
    h2Close,
    h2Ref,
    serverBind,
    serverRun,
    serverNext,
    serverStop,
    serverRef,
    requestDone,
    requestFail,
    serverRespond,
} from 'tuki:http/ops';
import {
    headerObject,
    httpError,
    validateHeaderName,
    validateHeaderValue,
} from 'tuki:node-http/wire';

const {
    Error,
    Number,
    String,
    Symbol,
    Date,
    Promise,
    Set,
    ObjectFreeze,
    ObjectKeys,
    ObjectCreate,
    ArrayIsArray,
    ArrayPrototypeIncludes,
    ArrayPrototypePush,
    StringPrototypeStartsWith,
    StringPrototypeToLowerCase,
    StringPrototypeSlice,
    StringPrototypeIncludes,
    DatePrototypeToUTCString,
    PromiseResolve,
    PromisePrototypeThen,
    SetPrototypeAdd,
    SetPrototypeDelete,
    SetPrototypeValues,
    SetIteratorPrototypeNext,
} = primordials;

const Emitter = EventEmitter as any;
const noop = () => {};
const errorOf = (error: any) => (error instanceof Error ? error : new Error(String(error)));
const unsupported = (feature: string) =>
    httpError('ERR_NOT_IMPLEMENTED', feature + ' is not implemented');
export const constants = ObjectFreeze({
    NGHTTP2_NO_ERROR: 0,
    NGHTTP2_PROTOCOL_ERROR: 1,
    NGHTTP2_INTERNAL_ERROR: 2,
    NGHTTP2_FLOW_CONTROL_ERROR: 3,
    NGHTTP2_SETTINGS_TIMEOUT: 4,
    NGHTTP2_STREAM_CLOSED: 5,
    NGHTTP2_FRAME_SIZE_ERROR: 6,
    NGHTTP2_REFUSED_STREAM: 7,
    NGHTTP2_CANCEL: 8,
    NGHTTP2_COMPRESSION_ERROR: 9,
    NGHTTP2_CONNECT_ERROR: 10,
    NGHTTP2_ENHANCE_YOUR_CALM: 11,
    NGHTTP2_INADEQUATE_SECURITY: 12,
    NGHTTP2_HTTP_1_1_REQUIRED: 13,
    HTTP2_HEADER_METHOD: ':method',
    HTTP2_HEADER_PATH: ':path',
    HTTP2_HEADER_STATUS: ':status',
    HTTP2_HEADER_AUTHORITY: ':authority',
    HTTP2_HEADER_SCHEME: ':scheme',
    HTTP2_HEADER_CONTENT_TYPE: 'content-type',
    HTTP2_HEADER_CONTENT_LENGTH: 'content-length',
    HTTP2_METHOD_GET: 'GET',
    HTTP2_METHOD_POST: 'POST',
    HTTP2_METHOD_PUT: 'PUT',
    HTTP2_METHOD_DELETE: 'DELETE',
    HTTP_STATUS_OK: 200,
    HTTP_STATUS_NOT_FOUND: 404,
    HTTP_STATUS_INTERNAL_SERVER_ERROR: 500,
    DEFAULT_SETTINGS_HEADER_TABLE_SIZE: 4096,
    DEFAULT_SETTINGS_INITIAL_WINDOW_SIZE: 65535,
    DEFAULT_SETTINGS_MAX_FRAME_SIZE: 16384,
    DEFAULT_SETTINGS_ENABLE_PUSH: 1,
});
export const sensitiveHeaders = Symbol('sensitiveHeaders');
function pairs(headers: any): string[] {
    const result: string[] = [];
    const names = ObjectKeys(headers ?? {});
    for (let i = 0; i < names.length; i++) {
        const name = names[i];
        if (StringPrototypeStartsWith(name, ':')) continue;
        if (name !== StringPrototypeToLowerCase(name))
            throw httpError('ERR_INVALID_HTTP_TOKEN', 'HTTP/2 header names must be lowercase');
        if (
            ArrayPrototypeIncludes(
                ['connection', 'upgrade', 'keep-alive', 'proxy-connection', 'transfer-encoding'],
                name,
            )
        )
            throw httpError(
                'ERR_HTTP2_INVALID_CONNECTION_HEADERS',
                'Forbidden HTTP/2 connection header: ' + name,
            );
        const values = ArrayIsArray(headers[name]) ? headers[name] : [headers[name]];
        for (let j = 0; j < values.length; j++) {
            const value = values[j];
            validateHeaderName(name);
            validateHeaderValue(name, value);
            ArrayPrototypePush(result, name, String(value));
        }
    }
    return result;
}
function nativeReader(source: any): any {
    return source == null ? null : acquireDefaultReader(createNativeReadableStream(source));
}
function nativeWriter(sink: any): any {
    return sink == null ? null : acquireWriter(createNativeWritableStream(sink));
}
export class Http2Stream extends Duplex {
    session: any;
    rstCode = 0;
    closed = false;
    pending = true;
    headersSent = false;
    sentHeaders: any;
    private readReady: Promise<any>;
    private writerReady: Promise<any>;
    private reader: any;
    private writer: any;
    private reading = false;
    private respondNative: ((headers: any, end: boolean) => any) | undefined;
    private writerResolve: ((writer: any) => void) | undefined;
    private writerReject: ((error: any) => void) | undefined;
    constructor(
        session: any,
        source: Promise<any>,
        sink: Promise<any> | undefined,
        respond?: (headers: any, end: boolean) => any,
    ) {
        super({ allowHalfOpen: true, autoDestroy: true });
        this.session = session;
        this.respondNative = respond;
        this.readReady = PromisePrototypeThen(source, (value) => {
            const reader = nativeReader(value);
            this.reader = reader;
            if (this.destroyed && reader)
                PromisePrototypeThen(cancelDefaultReader(reader), undefined, noop);
            return reader;
        });
        this.writerReady = PromisePrototypeThen(
            sink ??
                new Promise((resolve, reject) => {
                    this.writerResolve = resolve;
                    this.writerReject = reject;
                }),
            (value) => {
                const writer = nativeWriter(value);
                this.writer = writer;
                if (this.destroyed && writer)
                    PromisePrototypeThen(abortWriter(writer, undefined), undefined, noop);
                return writer;
            },
        );
        PromisePrototypeThen(this.readReady, undefined, (error) => this.destroy(errorOf(error)));
        PromisePrototypeThen(this.writerReady, undefined, noop);
    }
    _read() {
        if (this.reading) return;
        this.reading = true;
        PromisePrototypeThen(
            PromisePrototypeThen(this.readReady, async (reader) => {
                if (this.destroyed) return;
                if (reader === null) {
                    this.reading = false;
                    this.push(null);
                    return;
                }
                const result = await readDefaultReader(reader);
                if (this.destroyed) return;
                this.reading = false;
                if (result.done) this.push(null);
                else this.push(bufferFrom(result.value));
            }),
            undefined,
            (error) => {
                this.reading = false;
                this.destroy(errorOf(error));
            },
        );
    }
    respond(headers: any = { ':status': 200 }, options: any = {}): void {
        if (!this.respondNative) throw unsupported('respond on a client stream');
        if (this.headersSent) throw httpError('ERR_HTTP2_HEADERS_SENT', 'Headers already sent');
        if (options.waitForTrailers) throw unsupported('HTTP/2 trailers');
        const normalized = { ...headers, ':status': headers[':status'] ?? 200 };
        const sink = this.respondNative(normalized, options.endStream === true);
        this.headersSent = true;
        this.sentHeaders = normalized;
        this.pending = false;
        this.writerResolve!(sink);
        if (options.endStream === true && !this.writableEnded) this.end();
    }
    _write(chunk: any, _encoding: any, callback: any) {
        try {
            if (this.respondNative && !this.headersSent) this.respond();
        } catch (error) {
            callback(error);
            return;
        }
        PromisePrototypeThen(
            PromisePrototypeThen(this.writerReady, (writer) => {
                if (writer === null)
                    throw httpError(
                        'ERR_STREAM_WRITE_AFTER_END',
                        'HTTP/2 stream is closed for writing',
                    );
                return writeWriter(writer, chunk);
            }),
            () => callback(),
            (error) => callback(errorOf(error)),
        );
    }
    _final(callback: any) {
        try {
            if (this.respondNative && !this.headersSent) {
                this.respondNative({ ':status': 200 }, true);
                this.headersSent = true;
                this.writerResolve!(null);
            }
        } catch (error) {
            callback(error);
            return;
        }
        PromisePrototypeThen(
            PromisePrototypeThen(this.writerReady, (writer) =>
                writer === null ? undefined : closeWriter(writer),
            ),
            () => callback(),
            (error) => callback(errorOf(error)),
        );
    }
    close(code = 0, callback?: Function): void {
        this.rstCode = code;
        if (callback) this.once('close', callback);
        this.destroy();
    }
    _destroy(error: any, callback: Function) {
        this.closed = true;
        if (this.writerReject && !this.headersSent)
            this.writerReject(error ?? new Error('HTTP/2 stream closed'));
        if (this.reader)
            PromisePrototypeThen(cancelDefaultReader(this.reader, error), undefined, noop);
        if (this.writer && !this.writableFinished)
            PromisePrototypeThen(abortWriter(this.writer, error), undefined, noop);
        callback(error);
    }
    setTimeout(_ms: number, _callback?: Function): this {
        throw unsupported('HTTP/2 stream timeouts');
    }
    sendTrailers(_headers: any): void {
        throw unsupported('HTTP/2 trailers');
    }
    pushStream(_headers: any, _callback: any): void {
        throw unsupported('HTTP/2 server push');
    }
}
export class ClientHttp2Stream extends Http2Stream {}
export class ServerHttp2Stream extends Http2Stream {}
export class ClientHttp2Session extends Emitter {
    connecting = true;
    closed = false;
    destroyed = false;
    encrypted: boolean;
    alpnProtocol: string | undefined;
    private handle: any;
    private ready: Promise<any>;
    private referenced = true;
    private streams = new Set<Http2Stream>();
    private origin: URL;
    constructor(authority: any, options: any = {}, listener?: Function) {
        super();
        this.origin = new URL(authority);
        if (this.origin.protocol !== 'http:' && this.origin.protocol !== 'https:')
            throw httpError('ERR_INVALID_PROTOCOL', 'Invalid HTTP/2 protocol');
        if (options.createConnection || options.socket)
            throw unsupported('Custom HTTP/2 connections');
        if (options.settings) throw unsupported('Custom HTTP/2 settings');
        this.encrypted = this.origin.protocol === 'https:';
        let host = this.origin.hostname;
        if (StringPrototypeStartsWith(host, '[')) host = StringPrototypeSlice(host, 1, -1);
        const port = Number(this.origin.port || (this.encrypted ? 443 : 80));
        const tls = this.encrypted
            ? prepare({ ...options, ALPNProtocols: ['h2'] }, false)
            : undefined;
        if (listener) this.once('connect', listener);
        this.ready = PromisePrototypeThen(
            h2Connect(
                host,
                port,
                tls?.handle ?? null,
                tls?.servername ?? host,
                tls?.timeout ?? 10000,
            ),
            (result) => {
                const handle = result[0];
                const driver = result[1];
                this.handle = handle;
                this.connecting = false;
                h2Ref(handle, this.referenced);
                PromisePrototypeThen(
                    driver,
                    () => this.finish(),
                    (error) => this.finish(errorOf(error)),
                );
                if (this.destroyed) {
                    h2Close(handle, true);
                    throw httpError('ERR_HTTP2_INVALID_SESSION', 'Session destroyed');
                }
                this.alpnProtocol = 'h2';
                this.emit('connect', this, undefined);
                return handle;
            },
        );
        PromisePrototypeThen(this.ready, undefined, (error) => this.finish(errorOf(error)));
    }
    private finish(error?: any) {
        if (this.destroyed && this.handle === null) return;
        this.connecting = false;
        this.closed = true;
        this.destroyed = true;
        this.handle = null;
        const iterator = SetPrototypeValues(this.streams);
        for (
            let entry = SetIteratorPrototypeNext(iterator);
            !entry.done;
            entry = SetIteratorPrototypeNext(iterator)
        ) {
            if (!entry.value.destroyed) entry.value.destroy(error);
        }
        if (error) this.emit('error', error);
        this.emit('close');
    }
    request(headers: any = {}, options: any = {}): ClientHttp2Stream {
        if (this.closed || this.destroyed)
            throw httpError('ERR_HTTP2_INVALID_SESSION', 'Session closed');
        if (options.waitForTrailers) throw unsupported('HTTP/2 trailers');
        const method = String(headers[':method'] ?? 'GET');
        const path = String(headers[':path'] ?? '/');
        const scheme = String(
            headers[':scheme'] ?? StringPrototypeSlice(this.origin.protocol, 0, -1),
        );
        const authority = String(headers[':authority'] ?? this.origin.host);
        if (!StringPrototypeStartsWith(path, '/') || method === 'CONNECT')
            throw unsupported('HTTP/2 CONNECT or non-origin request target');
        const url = scheme + '://' + authority + path;
        const raw = pairs(headers);
        const end = options.endStream ?? ArrayPrototypeIncludes(['GET', 'HEAD', 'DELETE'], method);
        const request = PromisePrototypeThen(this.ready, (handle) =>
            h2Request(handle, method, url, raw, end),
        );
        const response = PromisePrototypeThen(request, (result) => result[1]);
        const stream = new ClientHttp2Stream(
            this,
            PromisePrototypeThen(response, (reply) => reply[2]),
            PromisePrototypeThen(request, (result) => result[0]),
        );
        SetPrototypeAdd(this.streams, stream);
        stream.once('close', () => SetPrototypeDelete(this.streams, stream));
        PromisePrototypeThen(
            request,
            () => {
                stream.pending = false;
                stream.emit('ready');
            },
            (error) => stream.destroy(errorOf(error)),
        );
        PromisePrototypeThen(
            response,
            (result) => {
                const status = result[0];
                const raw = result[1];
                if (!stream.destroyed)
                    stream.emit('response', { ':status': status, ...headerObject(raw) }, 0, raw);
            },
            (error) => stream.destroy(errorOf(error)),
        );
        if (end) stream.end();
        return stream;
    }
    close(callback?: Function): void {
        if (callback) this.once('close', callback);
        if (this.closed) return;
        this.closed = true;
        PromisePrototypeThen(this.ready, (handle) => h2Close(handle, false), noop);
    }
    destroy(error?: any, _code?: number): void {
        if (this.destroyed) return;
        this.destroyed = true;
        this.closed = true;
        PromisePrototypeThen(this.ready, (handle) => h2Close(handle, true), noop);
        if (error) {
            const iterator = SetPrototypeValues(this.streams);
            for (
                let entry = SetIteratorPrototypeNext(iterator);
                !entry.done;
                entry = SetIteratorPrototypeNext(iterator)
            )
                entry.value.destroy(error);
        }
    }
    ref(): this {
        this.referenced = true;
        if (this.handle) h2Ref(this.handle, true);
        return this;
    }
    unref(): this {
        this.referenced = false;
        if (this.handle) h2Ref(this.handle, false);
        return this;
    }
    settings(_settings: any, _callback?: Function): void {
        throw unsupported('HTTP/2 settings updates');
    }
    ping(..._args: any[]): boolean {
        throw unsupported('HTTP/2 ping');
    }
    goaway(..._args: any[]): void {
        throw unsupported('Explicit HTTP/2 GOAWAY');
    }
}
export function connect(authority: any, options?: any, listener?: Function): ClientHttp2Session {
    if (typeof options === 'function') {
        listener = options;
        options = {};
    }
    return new ClientHttp2Session(authority, options ?? {}, listener);
}

export class Http2ServerRequest extends Readable {
    headers: any;
    rawHeaders: string[];
    method: string;
    url: string;
    httpVersion: string;
    httpVersionMajor: number;
    httpVersionMinor: number;
    complete = false;
    aborted = false;
    stream: ServerHttp2Stream;
    socket: any;
    connection: any;
    trailers: any = {};
    rawTrailers: string[] = [];
    constructor(
        stream: ServerHttp2Stream,
        headers: any,
        raw: string[],
        version: number,
        peer: any,
    ) {
        super({ autoDestroy: false });
        this.stream = stream;
        this.headers = headers;
        this.rawHeaders = raw;
        this.method = headers[':method'];
        this.url = headers[':path'];
        this.httpVersion = version === 2 ? '2.0' : '1.1';
        this.httpVersionMajor = version;
        this.httpVersionMinor = version === 2 ? 0 : 1;
        this.socket = this.connection = peer;
        stream.pause();
        stream.on('data', (chunk) => {
            if (!this.push(chunk)) stream.pause();
        });
        stream.on('end', () => {
            this.complete = true;
            this.push(null);
        });
        stream.on('error', (error) => this.destroy(error));
    }
    _read() {
        this.stream.resume();
    }
    _destroy(error: any, cb: Function) {
        if (!this.complete) this.stream.destroy(error);
        cb(error);
    }
}
export class Http2ServerResponse extends Writable {
    statusCode = 200;
    sendDate = true;
    req: Http2ServerRequest;
    stream: ServerHttp2Stream;
    socket: any;
    private headers: any = ObjectCreate(null);
    constructor(req: Http2ServerRequest) {
        super({ autoDestroy: false });
        this.req = req;
        this.stream = req.stream;
        this.socket = req.socket;
    }
    get headersSent() {
        return this.stream.headersSent;
    }
    get finished() {
        return this.writableFinished;
    }
    setHeader(name: string, value: any): this {
        if (this.headersSent) throw httpError('ERR_HTTP2_HEADERS_SENT', 'Headers already sent');
        validateHeaderName(name);
        validateHeaderValue(name, value);
        this.headers[StringPrototypeToLowerCase(name)] = value;
        return this;
    }
    getHeader(name: string) {
        return this.headers[StringPrototypeToLowerCase(name)];
    }
    hasHeader(name: string) {
        return this.getHeader(name) !== undefined;
    }
    getHeaderNames() {
        return ObjectKeys(this.headers);
    }
    getHeaders() {
        return { ...this.headers };
    }
    removeHeader(name: string) {
        if (this.headersSent) throw httpError('ERR_HTTP2_HEADERS_SENT', 'Headers already sent');
        delete this.headers[StringPrototypeToLowerCase(name)];
    }
    writeHead(status: number, headers?: any): this {
        this.statusCode = status;
        if (headers) {
            const keys = ObjectKeys(headers);
            for (let i = 0; i < keys.length; i++) this.setHeader(keys[i], headers[keys[i]]);
        }
        this.flushHeaders();
        return this;
    }
    flushHeaders() {
        if (!this.headersSent) {
            if (this.sendDate && !this.hasHeader('date'))
                this.setHeader('date', DatePrototypeToUTCString(new Date()));
            this.stream.respond({ ...this.headers, ':status': this.statusCode });
        }
    }
    _write(chunk: any, encoding: any, cb: any) {
        try {
            this.flushHeaders();
            this.stream.write(chunk, encoding, cb);
        } catch (error) {
            cb(error);
        }
    }
    _final(cb: any) {
        try {
            this.flushHeaders();
            this.stream.end(cb);
        } catch (error) {
            cb(error);
        }
    }
    _destroy(error: any, cb: any) {
        if (error) this.stream.destroy(error);
        cb(error);
    }
}
export class Http2Server extends Emitter {
    private handle: any = null;
    private addressValue: any = null;
    private referenced = true;
    private closing = false;
    private opts: any;
    private secure: boolean;
    private prepared: any;
    constructor(options: any = {}, listener?: Function, secure = false) {
        super();
        this.opts = options;
        this.secure = secure;
        if (options.settings) throw unsupported('Custom HTTP/2 settings');
        this.prepared = secure
            ? prepare(
                  { ...options, ALPNProtocols: options.allowHTTP1 ? ['h2', 'http/1.1'] : ['h2'] },
                  true,
              )
            : undefined;
        if (listener) this.on('request', listener);
    }
    get listening() {
        return this.handle !== null && !this.closing;
    }
    address() {
        return this.listening ? this.addressValue : null;
    }
    listen(port: any = 0, host?: any, callback?: Function): this {
        if (this.handle !== null)
            throw httpError('ERR_SERVER_ALREADY_LISTEN', 'Server already listening');
        if (typeof port === 'object') {
            callback = typeof host === 'function' ? host : callback;
            host = port.host;
            port = port.port ?? 0;
        }
        if (typeof host === 'function') {
            callback = host;
            host = undefined;
        }
        if (callback) this.once('listening', callback);
        try {
            const binding = serverBind(
                host ?? '0.0.0.0',
                Number(port),
                this.opts.maxConnections ?? 1024,
                this.prepared?.handle ?? null,
                this.prepared?.timeout ?? 10000,
                this.secure && this.opts.allowHTTP1 ? 0 : 2,
            );
            const handle = binding[0];
            const address = binding[1];
            const bound = binding[2];
            this.handle = handle;
            this.closing = false;
            this.addressValue = {
                address,
                port: bound,
                family: StringPrototypeIncludes(address, ':') ? 'IPv6' : 'IPv4',
            };
            serverRef(handle, this.referenced);
            const run = serverRun(handle);
            PromisePrototypeThen(this.accept(handle), undefined, (error) => {
                serverStop(handle, true);
                this.emit('error', errorOf(error));
            });
            PromisePrototypeThen(
                run,
                () => this.finish(handle),
                (error) => {
                    this.finish(handle);
                    this.emit('error', errorOf(error));
                },
            );
            nextTick(() => {
                if (this.listening) this.emit('listening');
            });
        } catch (error) {
            nextTick(() => this.emit('error', errorOf(error)));
        }
        return this;
    }
    private finish(handle: any) {
        if (this.handle === handle) {
            this.handle = null;
            this.closing = false;
            this.emit('close');
        }
    }
    private async accept(handle: any) {
        while (this.handle === handle) {
            const incoming = await serverNext(handle);
            if (incoming === undefined) return;
            const ticket = incoming[0];
            const method = incoming[1];
            const url = incoming[2];
            const names = incoming[3];
            const values = incoming[4];
            const source = incoming[5];
            const address = incoming[6];
            const port = incoming[7];
            const family = incoming[8];
            const version = incoming[9];
            const parsed = new URL(url);
            const raw: string[] = [];
            for (let i = 0; i < names.length; i++) ArrayPrototypePush(raw, names[i], values[i]);
            const headers = {
                ':method': method,
                ':path': parsed.pathname + parsed.search,
                ':scheme': StringPrototypeSlice(parsed.protocol, 0, -1),
                ':authority': parsed.host,
                ...headerObject(raw),
            };
            const stream = new ServerHttp2Stream(
                undefined,
                PromiseResolve(source),
                undefined,
                (response, end) => {
                    const flat = pairs(response);
                    const names: string[] = [];
                    const values: string[] = [];
                    for (let i = 0; i < flat.length; i += 2) {
                        names[names.length] = flat[i];
                        values[values.length] = flat[i + 1];
                    }
                    return serverRespond(ticket, Number(response[':status']), names, values, !end);
                },
            );
            stream.pending = false;
            stream.on('finish', () => {
                if (!stream.readableEnded) stream.resume();
            });
            PromisePrototypeThen(
                requestDone(ticket),
                (completed) => {
                    if (!completed && !stream.destroyed) stream.destroy();
                },
                noop,
            );
            stream.once('close', () => {
                if (!stream.headersSent) requestFail(ticket);
            });
            const peer = {
                remoteAddress: address,
                remotePort: port,
                remoteFamily: family,
                encrypted: this.secure,
            };
            try {
                const hasStream = version === 2 && this.listenerCount('stream') > 0;
                const hasRequest = this.listenerCount('request') > 0;
                if (hasRequest) {
                    const req = new Http2ServerRequest(stream, headers, raw, version, peer);
                    const res = new Http2ServerResponse(req);
                    if (hasStream) this.emit('stream', stream, headers, 0, raw);
                    this.emit('request', req, res);
                } else if (hasStream) this.emit('stream', stream, headers, 0, raw);
                else {
                    stream.respond({ ':status': 404 }, { endStream: true });
                    stream.resume();
                }
            } catch (error) {
                requestFail(ticket);
                stream.destroy(errorOf(error));
            }
        }
    }
    close(callback?: Function): this {
        if (this.handle === null) {
            if (callback)
                nextTick(() =>
                    callback(httpError('ERR_SERVER_NOT_RUNNING', 'Server is not running')),
                );
            return this;
        }
        if (callback) this.once('close', callback);
        this.closing = true;
        serverRef(this.handle, true);
        serverStop(this.handle, false);
        return this;
    }
    closeAllConnections(): void {
        if (this.handle !== null) serverStop(this.handle, true);
    }
    ref(): this {
        this.referenced = true;
        if (this.handle !== null) serverRef(this.handle, true);
        return this;
    }
    unref(): this {
        this.referenced = false;
        if (this.handle !== null && !this.closing) serverRef(this.handle, false);
        return this;
    }
}
export class Http2SecureServer extends Http2Server {
    constructor(options: any = {}, listener?: Function) {
        super(options, listener, true);
    }
}
export function createServer(options?: any, listener?: Function): Http2Server {
    if (typeof options === 'function') {
        listener = options;
        options = {};
    }
    return new Http2Server(options ?? {}, listener);
}
export function createSecureServer(options: any, listener?: Function): Http2SecureServer {
    return new Http2SecureServer(options, listener);
}
export function getDefaultSettings() {
    return {
        headerTableSize: 4096,
        enablePush: true,
        initialWindowSize: 65535,
        maxFrameSize: 16384,
        maxConcurrentStreams: 4294967295,
        maxHeaderListSize: 65535,
        maxHeaderSize: 65535,
        enableConnectProtocol: false,
    };
}
export default {
    connect,
    createServer,
    createSecureServer,
    constants,
    sensitiveHeaders,
    getDefaultSettings,
    Http2Stream,
    ClientHttp2Stream,
    ServerHttp2Stream,
    ClientHttp2Session,
    Http2Server,
    Http2SecureServer,
    Http2ServerRequest,
    Http2ServerResponse,
};
