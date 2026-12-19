// Public Tuki HTTP server. The transport never calls JS directly.
import { primordials } from 'tuki:core/primordials';
import { prepare } from 'tuki:tls/private';
import type { TLSOptions, PreparedTLS } from 'tuki:tls/private';
import {
    Request,
    Response,
    createIncomingRequest as importedCreateIncomingRequest,
    isResponse as importedIsResponse,
    responseForHttp as importedResponseForHttp,
} from 'tuki:fetch/interfaces';
import { Headers } from 'tuki:fetch/headers';
import { binaryMessage, closeReason, messageData } from 'tuki:fetch/websocket';
import type { BinaryMessage, BinaryType } from 'tuki:fetch/websocket';
import {
    websocketAbort,
    websocketBuffered,
    websocketClose,
    websocketControl,
    websocketSend,
    websocketPause,
} from 'tuki:fetch/ops';
import type { WebSocketEvent } from 'tuki:fetch/ops';
import { headersRecord as importedHeadersRecord } from 'tuki:fetch/headers';
import {
    bodyStream,
    isBodyUnusable as importedIsBodyUnusable,
    takeFixedBody as importedTakeFixedBody,
} from 'tuki:fetch/body';
import {
    createAbortSignal as importedCreateAbortSignal,
    signalAbort,
} from 'tuki:events/algorithms';
import { URL } from 'tuki:url/private';
import {
    createNativeReadableStream as importedCreateNativeReadableStream,
    createNativeWritableStream,
    abortNativeReadableStream,
    pipeReadableToWritable,
    cancelReadableStream,
} from 'tuki:streams/private';
import {
    serverBind,
    serverRun,
    serverStop,
    serverRef,
    serverPending,
    serverUpgrade,
    requestDone as importedRequestDone,
    requestStatus as importedRequestStatus,
    requestHeaders as importedRequestHeaders,
    requestPeer,
    serverRespond as importedServerRespond,
    requestFail as importedRequestFail,
} from 'tuki:http/ops';
import type { FetchExchange } from 'tuki:http/ops';

// LibJS looks up an imported binding on every read. Module-local copies keep the imports
// that run for every request cheap. The copied let exports are assigned while their own
// modules evaluate, before this module runs.
const headersRecord = importedHeadersRecord;
const createIncomingRequest = importedCreateIncomingRequest;
const isResponse = importedIsResponse;
const responseForHttp = importedResponseForHttp;
const isBodyUnusable = importedIsBodyUnusable;
const takeFixedBody = importedTakeFixedBody;
const serverRespond = importedServerRespond;
const requestFail = importedRequestFail;
const requestHeaders = importedRequestHeaders;
const requestStatus = importedRequestStatus;
const requestDone = importedRequestDone;
const createAbortSignal = importedCreateAbortSignal;
const createNativeReadableStream = importedCreateNativeReadableStream;

const {
    ReflectApply,
    ReflectHas,
    TypeError,
    RangeError,
    DOMException,
    NumberIsInteger,
    PromiseResolve,
    PromisePrototypeThen,
    WeakMap,
    WeakMapPrototypeGet,
    WeakMapPrototypeSet,
    ObjectDefineProperty,
    StringPrototypeIncludes,
} = primordials;

export type FetchHandler = (
    request: Request,
    server: Server,
) => Response | undefined | void | Promise<Response | undefined | void>;

export interface WebSocketHandlers {
    open?(socket: ServerWebSocket): void;
    message?(socket: ServerWebSocket, message: string | BinaryMessage): void;
    close?(socket: ServerWebSocket, code: number, reason: string): void;
    ping?(socket: ServerWebSocket, data: BinaryMessage): void;
    pong?(socket: ServerWebSocket, data: BinaryMessage): void;
    drain?(socket: ServerWebSocket): void;
    error?(error: unknown, socket: ServerWebSocket): void;
    maxPayloadLength?: number;
    backpressureLimit?: number;
    closeOnBackpressureLimit?: boolean;
    idleTimeout?: number;
    sendPings?: boolean;
}

type ResolvedWebSocketHandlers = WebSocketHandlers & {
    maxPayloadLength: number;
    backpressureLimit: number;
    idleTimeout: number;
    flags: number;
};

const DEFAULT_WS_LIMIT = 16 * 1024 * 1024;

function wsLimit(value: unknown, fallback: number, name: string, max = 0xffffffff): number {
    if (value === undefined) return fallback;
    if (typeof value !== 'number' || !NumberIsInteger(value) || value < 0 || value > max)
        throw new RangeError('Invalid WebSocket ' + name);
    return value;
}

function wsBoolean(value: unknown, fallback: boolean, name: string): boolean {
    if (value === undefined) return fallback;
    if (typeof value !== 'boolean') throw new TypeError('Invalid WebSocket ' + name);
    return value;
}

function resolveWebSocketHandlers(options: WebSocketHandlers): ResolvedWebSocketHandlers {
    if (options === null || typeof options !== 'object') throw new TypeError('Invalid ws handlers');
    const open = options.open;
    const message = options.message;
    const close = options.close;
    const ping = options.ping;
    const pong = options.pong;
    const drain = options.drain;
    const error = options.error;
    if (
        (open !== undefined && typeof open !== 'function') ||
        (message !== undefined && typeof message !== 'function') ||
        (close !== undefined && typeof close !== 'function') ||
        (ping !== undefined && typeof ping !== 'function') ||
        (pong !== undefined && typeof pong !== 'function') ||
        (drain !== undefined && typeof drain !== 'function') ||
        (error !== undefined && typeof error !== 'function')
    ) {
        throw new TypeError('WebSocket handlers must be functions');
    }
    const maxPayloadLength = wsLimit(
        options.maxPayloadLength,
        DEFAULT_WS_LIMIT,
        'maxPayloadLength',
    );
    const backpressureLimit = wsLimit(
        options.backpressureLimit,
        DEFAULT_WS_LIMIT,
        'backpressureLimit',
    );
    const idleTimeout = wsLimit(options.idleTimeout, 120, 'idleTimeout', 960);
    const sendPings = wsBoolean(options.sendPings, true, 'sendPings');
    const closeOnBackpressureLimit = wsBoolean(
        options.closeOnBackpressureLimit,
        false,
        'closeOnBackpressureLimit',
    );
    return {
        open,
        message,
        close,
        ping,
        pong,
        drain,
        error,
        maxPayloadLength,
        backpressureLimit,
        idleTimeout,
        sendPings,
        closeOnBackpressureLimit,
        flags:
            (sendPings ? 1 : 0) |
            (closeOnBackpressureLimit ? 2 : 0) |
            (ping !== undefined ? 4 : 0) |
            (pong !== undefined ? 8 : 0) |
            (drain !== undefined ? 16 : 0),
    };
}

export interface UpgradeOptions {
    data?: unknown;
    headers?: ConstructorParameters<typeof Headers>[0];
}

export type ErrorHandler = (error: unknown, server: Server) => Response | Promise<Response>;

export interface ServerOptions {
    port?: number;
    hostname?: string;
    fetch?: FetchHandler;
    error?: ErrorHandler;
    maxConnections?: number;
    ws?: WebSocketHandlers;
    tls?: TLSOptions | boolean;
    version?: 1 | 2 | 'auto';
}

export interface SocketAddress {
    address: string;
    port: number;
    family: 'IPv4' | 'IPv6';
}

function noop(): void {}
function portNumber(port: number): number {
    if (!NumberIsInteger(port) || port < 0 || port > 65535) throw new RangeError('Invalid port');
    return port;
}
function connectionLimit(value: number): number {
    if (!NumberIsInteger(value) || value < 1 || value > 0xffffffff)
        throw new RangeError('Invalid maxConnections');
    return value;
}
function hostnameValue(value: string): string {
    if (typeof value !== 'string' || value.length === 0) throw new TypeError('Invalid hostname');
    return value;
}
function formatURL(hostname: string, port: number, protocol: 'http' | 'https'): string {
    return (
        protocol +
        '://' +
        (StringPrototypeIncludes(hostname, ':') ? '[' + hostname + ']' : hostname) +
        ':' +
        port +
        '/'
    );
}

const socketToken = {};
let attachSocket: (socket: ServerWebSocket, handle: unknown) => void;
let dispatchSocket: (socket: ServerWebSocket, event: WebSocketEvent) => void;

export class ServerWebSocket {
    #handle: unknown;
    #state = 0;
    #protocol = '';
    #handlers: WebSocketHandlers;
    #binaryType: BinaryType = 'uint8array';
    #remoteAddress: string;
    data: unknown;

    constructor(token: object, handlers: WebSocketHandlers, data: unknown, address: string) {
        if (token !== socketToken) throw new TypeError('Illegal constructor');
        this.#handlers = handlers;
        this.data = data;
        this.#remoteAddress = address;
    }

    static {
        attachSocket = (socket, handle) => {
            socket.#handle = handle;
        };
        dispatchSocket = (socket, event) => socket.#dispatch(event);
    }

    get readyState(): number {
        return this.#state;
    }
    get protocol(): string {
        return this.#protocol;
    }
    get bufferedAmount(): number {
        return websocketBuffered(this.#handle);
    }

    get remoteAddress(): string {
        return this.#remoteAddress;
    }
    get binaryType(): BinaryType {
        return this.#binaryType;
    }
    set binaryType(value: BinaryType) {
        if (value !== 'uint8array' && value !== 'arraybuffer' && value !== 'blob')
            throw new TypeError('Invalid WebSocket binaryType');
        this.#binaryType = value;
    }

    getBufferedAmount(): number {
        return websocketBuffered(this.#handle);
    }

    #send(data: string | Uint8Array): number {
        if (this.#state !== 1) return 0;
        const size = websocketSend(this.#handle, data);
        return size < 0 ? 0 : size;
    }

    send(value: unknown): number {
        if (this.#state !== 1) return 0;
        return this.#send(messageData(value));
    }

    sendText(value: string): number {
        if (typeof value !== 'string') throw new TypeError('WebSocket text must be a string');
        return this.#send(messageData(value));
    }

    sendBinary(value: unknown): number {
        const data = messageData(value);
        if (typeof data === 'string')
            throw new TypeError('WebSocket binary data must be a Blob or BufferSource');
        return this.#send(data);
    }

    #control(value: unknown, ping: boolean): number {
        if (this.#state !== 1) return 0;
        const data = messageData(value);
        if (this.#state !== 1) return 0;
        const size = websocketControl(this.#handle, data, ping);
        return size < 0 ? 0 : size;
    }

    ping(value: unknown = ''): number {
        return this.#control(value, true);
    }

    pong(value: unknown = ''): number {
        return this.#control(value, false);
    }

    pause(): void {
        if (this.#state === 1) websocketPause(this.#handle, true);
    }

    resume(): void {
        if (this.#state === 1) websocketPause(this.#handle, false);
    }

    close(code = 1000, reason = ''): void {
        if (
            !NumberIsInteger(code) ||
            code < 1000 ||
            code > 4999 ||
            code === 1004 ||
            code === 1005 ||
            code === 1006 ||
            code === 1015 ||
            (code >= 1016 && code < 3000)
        ) {
            throw new RangeError('Invalid WebSocket close code');
        }
        const message = closeReason(reason);
        if (this.#state >= 2) return;
        websocketClose(this.#handle, code, message);
        this.#state = 2;
    }

    terminate(): void {
        if (this.#state === 3) return;
        this.#state = 2;
        websocketAbort(this.#handle);
    }

    #dispatch(event: WebSocketEvent): void {
        const handlers = this.#handlers;
        try {
            if (event[0] === 'open') {
                if (this.#state !== 0) return;
                this.#state = 1;
                this.#protocol = event[1];
                if (handlers.open !== undefined) ReflectApply(handlers.open, handlers, [this]);
            } else if (event[0] === 'message') {
                if (this.#state !== 1 || handlers.message === undefined) return;
                const value = event[1];
                const data =
                    typeof value === 'string' ? value : binaryMessage(value, this.#binaryType);
                ReflectApply(handlers.message, handlers, [this, data]);
            } else if (event[0] === 'ping' || event[0] === 'pong') {
                if (this.#state !== 1) return;
                const handler = event[0] === 'ping' ? handlers.ping : handlers.pong;
                if (handler !== undefined)
                    ReflectApply(handler, handlers, [
                        this,
                        binaryMessage(event[1], this.#binaryType),
                    ]);
            } else if (event[0] === 'drain') {
                if (this.#state === 1 && handlers.drain !== undefined)
                    ReflectApply(handlers.drain, handlers, [this]);
            } else if (event[0] === 'close') {
                this.#state = 3;
                if (handlers.close !== undefined)
                    ReflectApply(handlers.close, handlers, [this, event[1], event[2]]);
            }
        } catch (error) {
            if (handlers.error === undefined) throw error;
            ReflectApply(handlers.error, handlers, [error, this]);
        }
    }
}

export class Server {
    #fetch: FetchHandler | undefined;
    #error: ErrorHandler | undefined;
    #ws: ResolvedWebSocketHandlers | undefined;
    #upgraded = new WeakMap<Request, boolean>();
    #port: number;
    #hostname: string;
    #maxConnections: number;
    #version: 1 | 2 | 'auto';
    #tls: PreparedTLS | undefined;
    #handle: unknown = null;
    #completion: Promise<void> | undefined;
    #stopping = false;
    #referenced = true;
    #peers = new WeakMap<Request, unknown>();

    constructor(options: ServerOptions = {}) {
        if (options === null || typeof options !== 'object')
            throw new TypeError('Invalid server options');
        const unsupportedOptions = ['unix', 'websocket'];
        for (let index = 0; index < unsupportedOptions.length; index++) {
            const name = unsupportedOptions[index];
            if (options[name] !== undefined) {
                throw new TypeError('Unsupported server option: ' + name);
            }
        }
        this.#port = portNumber(options.port ?? 3000);
        this.#hostname = hostnameValue(options.hostname ?? '0.0.0.0');
        this.#maxConnections = connectionLimit(options.maxConnections ?? 1024);
        this.#version = options.version ?? 1;
        if (this.#version !== 1 && this.#version !== 2 && this.#version !== 'auto')
            throw new TypeError('Invalid HTTP version');
        if (options.tls && options.tls !== true && options.tls.ALPNProtocols !== undefined)
            throw new TypeError('HTTP server ALPN is selected by version');
        this.#tls =
            options.tls === undefined || options.tls === false
                ? undefined
                : prepare(
                      {
                          ...(options.tls === true ? {} : options.tls),
                          ALPNProtocols:
                              this.#version === 1
                                  ? ['http/1.1']
                                  : this.#version === 2
                                    ? ['h2']
                                    : ['h2', 'http/1.1'],
                      },
                      true,
                  );
        this.reload(options);
    }

    get port(): number {
        return this.#port;
    }
    get hostname(): string {
        return this.#hostname;
    }
    get version(): 1 | 2 | 'auto' {
        return this.#version;
    }
    get protocol(): 'http' | 'https' {
        return this.#tls === undefined ? 'http' : 'https';
    }
    get url(): URL {
        return new URL(formatURL(this.#hostname, this.#port, this.protocol));
    }
    get listening(): boolean {
        return this.#handle !== null && !this.#stopping;
    }
    get pendingRequests(): number {
        return this.#handle === null ? 0 : serverPending(this.#handle);
    }

    listen(port = this.#port, hostname = this.#hostname): this {
        if (this.#handle !== null) throw new TypeError('Server is already running or stopping');
        if (this.#fetch === undefined) throw new TypeError('A fetch handler is required');
        const binding = serverBind(
            hostnameValue(hostname),
            portNumber(port),
            this.#maxConnections,
            this.#tls?.handle ?? null,
            this.#tls?.timeout ?? 10000,
            this.#version === 'auto' ? 0 : this.#version,
        );
        const handle = binding[0];
        const boundHost = binding[1];
        const boundPort = binding[2];
        this.#port = boundPort;
        this.#hostname = boundHost;
        this.#handle = handle;
        this.#stopping = false;
        serverRef(handle, this.#referenced);
        try {
            // Each exchange runs the callback as its own host event, with a microtask
            // checkpoint after it, in the async context that is current here.
            this.#completion = serverRun(handle, (incoming: FetchExchange) =>
                this.#accept(handle, incoming),
            );
        } catch (error) {
            this.#handle = null;
            throw error;
        }
        const completion = this.#completion;
        const reset = () => {
            if (this.#handle === handle) {
                this.#handle = null;
                this.#stopping = false;
            }
        };
        PromisePrototypeThen(completion, reset, reset);
        return this;
    }

    stop(closeActiveConnections = false): Promise<void> {
        if (typeof closeActiveConnections !== 'boolean') throw new TypeError('Invalid stop option');
        if (this.#handle === null) return this.#completion ?? PromiseResolve(undefined);
        this.#stopping = true;
        // An explicitly awaited shutdown must be able to finish even after unref().
        serverRef(this.#handle, true);
        serverStop(this.#handle, closeActiveConnections);
        return this.#completion!;
    }

    ref(): this {
        this.#referenced = true;
        if (this.#handle !== null) serverRef(this.#handle, true);
        return this;
    }

    unref(): this {
        this.#referenced = false;
        if (this.#handle !== null && !this.#stopping) serverRef(this.#handle, false);
        return this;
    }

    reload(options: Pick<ServerOptions, 'fetch' | 'error' | 'ws'>): this {
        if (options === null || typeof options !== 'object')
            throw new TypeError('Invalid reload options');
        const handler = options.fetch;
        const error = options.error;
        if (handler !== undefined && typeof handler !== 'function')
            throw new TypeError('fetch must be a function');
        if (error !== undefined && typeof error !== 'function')
            throw new TypeError('error must be a function');
        if (options.ws !== undefined) this.#ws = resolveWebSocketHandlers(options.ws);
        if (handler !== undefined) this.#fetch = handler;
        if (error !== undefined) this.#error = error;
        return this;
    }

    requestIP(request: Request): SocketAddress | null {
        const ticket = WeakMapPrototypeGet(this.#peers, request);
        if (ticket === undefined) return null;
        const peer = requestPeer(ticket);
        const address = peer[0];
        const port = peer[1];
        const family = peer[2];
        return { address, port, family };
    }

    upgrade(request: Request, options: UpgradeOptions = {}): boolean {
        const handlers = this.#ws;
        if (handlers === undefined || this.#stopping) return false;
        const ticket = WeakMapPrototypeGet(this.#peers, request);
        if (ticket === undefined || WeakMapPrototypeGet(this.#upgraded, request)) return false;
        if (options === null || typeof options !== 'object')
            throw new TypeError('Invalid upgrade options');
        const headers = headersRecord(new Headers(options.headers));
        const socket = new ServerWebSocket(
            socketToken,
            handlers,
            options.data,
            requestPeer(ticket)[0],
        );
        let accepted = false;
        const handle = serverUpgrade(
            ticket,
            (event) => {
                if (accepted) dispatchSocket(socket, event);
            },
            headers.names,
            headers.values,
            [
                handlers.maxPayloadLength,
                handlers.backpressureLimit,
                handlers.idleTimeout,
                handlers.flags,
            ],
        );
        if (handle === undefined) return false;
        attachSocket(socket, handle);
        accepted = true;
        WeakMapPrototypeSet(this.#upgraded, request, true);
        return true;
    }

    /** Invoke the current handler without opening a TCP connection. */
    async fetch(input: unknown, init?: unknown): Promise<Response> {
        return (await this.#invoke(new Request(input, init))) as Response;
    }

    #validateResponse(result: unknown): Response {
        const state = responseForHttp(result);
        if (state.status < 200 || state.status > 599) throw new TypeError('Invalid HTTP response');
        if (isBodyUnusable(state.body)) throw new TypeError('Response body is unusable');
        return result as Response;
    }

    async #recover(error: unknown): Promise<Response> {
        if (this.#error !== undefined) {
            try {
                return this.#validateResponse(await ReflectApply(this.#error, this, [error, this]));
            } catch {}
        }
        return new Response('Internal Server Error', { status: 500 });
    }

    async #settleResponse(result: unknown, request: Request): Promise<Response | undefined> {
        try {
            const response = await result;
            if (this.#ws !== undefined && WeakMapPrototypeGet(this.#upgraded, request)) return;
            return this.#validateResponse(response);
        } catch (error) {
            if (this.#ws !== undefined && WeakMapPrototypeGet(this.#upgraded, request)) return;
            return this.#recover(error);
        }
    }

    #invoke(request: Request): Response | undefined | Promise<Response | undefined> {
        try {
            const handler = this.#fetch;
            if (handler === undefined) throw new TypeError('A fetch handler is required');
            const result = ReflectApply(handler, this, [request, this]);
            // Only branded Responses without a then property bypass assimilation.
            // Promises, arbitrary thenables and invalid values use the original path.
            if (this.#ws !== undefined && WeakMapPrototypeGet(this.#upgraded, request)) {
                return this.#settleResponse(result, request);
            }
            if (isResponse(result) && !ReflectHas(result, 'then')) {
                return this.#validateResponse(result);
            }
            return this.#settleResponse(result, request);
        } catch (error) {
            if (this.#ws !== undefined && WeakMapPrototypeGet(this.#upgraded, request)) return;
            return this.#recover(error);
        }
    }

    #accept(handle: unknown, incoming: FetchExchange): void {
        if (this.#handle !== handle) {
            this.#fail(incoming[0]);
            return;
        }
        const pending = this.#respond(incoming);
        if (pending !== undefined) {
            PromisePrototypeThen(pending, noop, () => this.#fail(incoming[0]));
        }
    }

    #fail(ticket: unknown): void {
        try {
            requestFail(ticket);
        } catch {}
    }

    #respond(incoming: FetchExchange): void | Promise<void> {
        const ticket = incoming[0];
        const method = incoming[1];
        const url = incoming[2];
        const source = incoming[3];
        try {
            const stream = source === null ? null : createNativeReadableStream(source);
            let signal: ReturnType<typeof createAbortSignal> | undefined;
            const getSignal = () => {
                if (signal !== undefined) return signal;
                const created = createAbortSignal();
                signal = created;
                const onDone = (completed: boolean) => {
                    if (!completed) {
                        const reason = new DOMException('The client disconnected', 'AbortError');
                        signalAbort(created, reason);
                        if (stream !== null) abortNativeReadableStream(stream, reason);
                    }
                };
                const status = requestStatus(ticket);
                if (status === undefined) {
                    PromisePrototypeThen(requestDone(ticket), onDone, noop);
                } else {
                    onDone(status);
                }
                return created;
            };
            // Request streams must observe disconnects even if the handler never
            // reads request.signal. Bodyless fixed responses need no watcher.
            if (stream !== null) getSignal();
            const request = createIncomingRequest(
                method,
                url,
                () => requestHeaders(ticket),
                stream,
                getSignal,
            );
            WeakMapPrototypeSet(this.#peers, request, ticket);
            const invocation = this.#invoke(request);
            if (invocation === undefined) return;
            if (isResponse(invocation)) {
                return this.#send(ticket, method, invocation, getSignal);
            }
            return this.#respondAsync(ticket, method, invocation, getSignal);
        } catch {
            this.#fail(ticket);
        }
    }

    async #respondAsync(
        ticket: unknown,
        method: string,
        response: Promise<Response | undefined>,
        getSignal: () => ReturnType<typeof createAbortSignal>,
    ): Promise<void> {
        try {
            const result = await response;
            if (result !== undefined) await this.#send(ticket, method, result, getSignal);
        } catch {
            this.#fail(ticket);
        }
    }

    #send(
        ticket: unknown,
        method: string,
        response: Response,
        getSignal: () => ReturnType<typeof createAbortSignal>,
    ): void | Promise<void> {
        const state = responseForHttp(response);
        // The native call only reads the header list, so it receives the list's own arrays.
        const headers = headersRecord(state.headers);
        // Do not materialize streams for finite bodies that have never been exposed.
        const fixed =
            state.body !== null &&
            method !== 'HEAD' &&
            state.status !== 204 &&
            state.status !== 205 &&
            state.status !== 304
                ? takeFixedBody(state.body)
                : undefined;
        if (fixed !== undefined) {
            serverRespond(ticket, state.status, headers.names, headers.values, true, fixed);
            return;
        }
        const body = state.body === null ? null : bodyStream(state.body);
        const sink = serverRespond(
            ticket,
            state.status,
            headers.names,
            headers.values,
            body !== null,
            undefined,
        );
        if (body !== null) {
            if (sink !== null) {
                return pipeReadableToWritable(body, createNativeWritableStream(sink), getSignal());
            }
            return cancelReadableStream(body, undefined);
        }
    }
}

ObjectDefineProperty(Server.prototype, primordials.SymbolToStringTag, {
    value: 'Server',
    configurable: true,
});

export function serve(options: ServerOptions & { fetch: FetchHandler }): Server {
    return new Server(options).listen();
}

export default { Server, serve };
