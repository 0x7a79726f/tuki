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
    serverNextBatch as importedServerNextBatch,
    serverStop,
    serverRef,
    serverPending,
    requestDone as importedRequestDone,
    requestStatus as importedRequestStatus,
    requestHeaders as importedRequestHeaders,
    requestPeer,
    serverRespond as importedServerRespond,
    requestFail as importedRequestFail,
} from 'tuki:http/ops';

// LibJS looks up an imported binding on every read. Module-local copies keep the imports
// that run for every request cheap. The copied let exports are assigned while their own
// modules evaluate, before this module runs.
const headersRecord = importedHeadersRecord;
const createIncomingRequest = importedCreateIncomingRequest;
const isResponse = importedIsResponse;
const responseForHttp = importedResponseForHttp;
const isBodyUnusable = importedIsBodyUnusable;
const takeFixedBody = importedTakeFixedBody;
const serverNextBatch = importedServerNextBatch;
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

export type FetchHandler = (request: Request, server: Server) => Response | Promise<Response>;
export type ErrorHandler = (error: unknown, server: Server) => Response | Promise<Response>;

export interface ServerOptions {
    port?: number;
    hostname?: string;
    fetch?: FetchHandler;
    error?: ErrorHandler;
    maxConnections?: number;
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

export class Server {
    #fetch: FetchHandler | undefined;
    #error: ErrorHandler | undefined;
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
        const [handle, boundHost, boundPort] = serverBind(
            hostnameValue(hostname),
            portNumber(port),
            this.#maxConnections,
            this.#tls?.handle ?? null,
            this.#tls?.timeout ?? 10000,
            this.#version === 'auto' ? 0 : this.#version,
        );
        this.#port = boundPort;
        this.#hostname = boundHost;
        this.#handle = handle;
        this.#stopping = false;
        serverRef(handle, this.#referenced);
        try {
            this.#completion = serverRun(handle);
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
        // Receive bounded batches; each handler gets its own promise job and may
        // continue asynchronously without blocking dispatch of the next request.
        PromisePrototypeThen(this.#dispatch(handle), noop, () => {
            if (this.#handle === handle) serverStop(handle, true);
        });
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

    reload(options: Pick<ServerOptions, 'fetch' | 'error'>): this {
        if (options === null || typeof options !== 'object')
            throw new TypeError('Invalid reload options');
        const handler = options.fetch;
        const error = options.error;
        if (handler !== undefined && typeof handler !== 'function')
            throw new TypeError('fetch must be a function');
        if (error !== undefined && typeof error !== 'function')
            throw new TypeError('error must be a function');
        if (handler !== undefined) this.#fetch = handler;
        if (error !== undefined) this.#error = error;
        return this;
    }

    requestIP(request: Request): SocketAddress | null {
        const ticket = WeakMapPrototypeGet(this.#peers, request);
        if (ticket === undefined) return null;
        const [address, port, family] = requestPeer(ticket);
        return { address, port, family };
    }

    /** Invoke the current handler without opening a TCP connection. */
    async fetch(input: unknown, init?: unknown): Promise<Response> {
        return this.#invoke(new Request(input, init));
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

    async #settleResponse(result: unknown): Promise<Response> {
        try {
            return this.#validateResponse(await result);
        } catch (error) {
            return this.#recover(error);
        }
    }

    #invoke(request: Request): Response | Promise<Response> {
        try {
            const handler = this.#fetch;
            if (handler === undefined) throw new TypeError('A fetch handler is required');
            const result = ReflectApply(handler, this, [request, this]);
            // Only branded Responses without a then property bypass assimilation.
            // Promises, arbitrary thenables and invalid values use the original path.
            if (isResponse(result) && !ReflectHas(result, 'then')) {
                return this.#validateResponse(result);
            }
            return this.#settleResponse(result);
        } catch (error) {
            return this.#recover(error);
        }
    }

    async #dispatch(handle: unknown): Promise<void> {
        let batches = 0;
        while (this.#handle === handle) {
            // A continuously full queue must not starve timers and other host
            // completions by keeping the VM's microtask checkpoint busy forever.
            const batch = await serverNextBatch(handle, ++batches % 4 === 0);
            if (batch.length === 0) return;
            if (this.#handle !== handle) {
                for (let i = 0; i < batch.length; i++) requestFail(batch[i][0]);
                return;
            }
            // Register every reaction before running any handler. This preserves the
            // dispatch context even if a handler calls AsyncLocalStorage.enterWith().
            const ready = PromiseResolve(undefined);
            for (let i = 0; i < batch.length; i++) {
                const incoming = batch[i];
                PromisePrototypeThen(
                    ready,
                    () => {
                        const pending = this.#respond(incoming);
                        if (pending !== undefined) {
                            PromisePrototypeThen(pending, noop, () => this.#fail(incoming[0]));
                        }
                    },
                    noop,
                );
            }
        }
    }

    #fail(ticket: unknown): void {
        try {
            requestFail(ticket);
        } catch {}
    }

    #respond(incoming: Awaited<ReturnType<typeof serverNextBatch>>[number]): void | Promise<void> {
        const [ticket, method, url, source] = incoming;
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
        response: Promise<Response>,
        getSignal: () => ReturnType<typeof createAbortSignal>,
    ): Promise<void> {
        try {
            await this.#send(ticket, method, await response, getSignal);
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
