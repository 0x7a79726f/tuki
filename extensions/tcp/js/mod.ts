import { primordials } from 'tuki:core/primordials';
import { capture, inContext } from 'tuki:core/async_context';
import type { Context } from 'tuki:core/async_context';
import { setTimeout, clearTimeout } from 'tuki:timers/mod';
import * as transport from 'tuki:tcp/private';
import type { Connection, Payload } from 'tuki:tcp/private';
import { prepare } from 'tuki:tls/private';
import type { TLSOptions, PreparedTLS } from 'tuki:tls/private';

const {
    TypeError,
    RangeError,
    NumberIsInteger,
    NumberIsFinite,
    PromiseResolve,
    PromiseWithResolvers,
    PromisePrototypeThen,
    ObjectFreeze,
    Set,
    SetPrototypeAdd,
    SetPrototypeDelete,
    SetPrototypeGetSize,
    SetPrototypeValues,
    SetIteratorPrototypeNext,
    Uint8Array,
} = primordials;

export interface SocketHandlers<T = unknown> {
    open?(socket: Socket<T>): void;
    data?(socket: Socket<T>, data: Uint8Array): void;
    drain?(socket: Socket<T>): void;
    end?(socket: Socket<T>): void;
    close?(socket: Socket<T>, error?: unknown): void;
    error?(socket: Socket<T>, error: unknown): void;
    connectError?(socket: Socket<T>, error: unknown): void;
    timeout?(socket: Socket<T>): void;
}
export interface Options<T> {
    socket?: SocketHandlers<T>;
    hostname?: string;
    port?: number;
    allowHalfOpen?: boolean;
    tls?: TLSOptions | boolean;
}
export interface Endpoint<T = unknown> {
    hostname?: string;
    port?: number;
    data?: T;
    tls?: TLSOptions | boolean;
}
type Event = keyof SocketHandlers;
const names: Event[] = [
    'open',
    'data',
    'drain',
    'end',
    'close',
    'error',
    'connectError',
    'timeout',
];
function handlers<T>(options: Options<T>): SocketHandlers<T> {
    if (options === null || typeof options !== 'object') throw new TypeError('Invalid options');
    const input = options.socket ?? {};
    if (typeof input !== 'object') throw new TypeError('Invalid socket handlers');
    const result: SocketHandlers<T> = {};
    for (let i = 0; i < names.length; i++) {
        const key = names[i];
        const value = input[key];
        if (value !== undefined && typeof value !== 'function')
            throw new TypeError('Invalid socket handler: ' + key);
        result[key] = value as never;
    }
    return ObjectFreeze(result);
}
function noop() {}
function observe(promise: Promise<unknown>, onError: (error: unknown) => void) {
    PromisePrototypeThen(promise, noop, onError);
}
const token = {};

let attach: (socket: Socket<any>, connection: Connection) => void;
let failedHandshake: (socket: Socket<any>, error: unknown) => void;
let pendingHandshake: (socket: Socket<any>, connection: Connection) => void;
let connectFailed: (socket: Socket<any>, error: unknown) => void;

export class Socket<T = unknown> {
    data: T;
    #handle: unknown = null;
    #handlers: SocketHandlers<T>;
    #context: Context;
    #allowHalfOpen: boolean;
    #closed = false;
    #paused = false;
    #reading = false;
    #pending: Uint8Array | undefined;
    #readEnded = false;
    #writeEnded = false;
    #shutdownPending = false;
    #waiting = false;
    #ending: Uint8Array | undefined;
    #endRequested = false;
    #referenced = true;
    #timer: ReturnType<typeof setTimeout> | undefined;
    #seconds = 0;
    #tls: transport.TLSInfo | undefined;
    #local: transport.Address | undefined;
    #remote: transport.Address | undefined;
    #bytesRead = 0;
    #bytesWritten = 0;
    #onClose: () => void;
    constructor(
        key: object,
        callbacks: SocketHandlers<T>,
        halfOpen: boolean,
        data: T,
        onClose = noop,
    ) {
        if (key !== token) throw new TypeError('Sockets are created by Server or Client');
        this.#handlers = callbacks;
        this.#context = capture();
        this.#allowHalfOpen = halfOpen;
        this.data = data;
        this.#onClose = onClose;
    }
    get encrypted() {
        return this.#tls !== undefined;
    }
    get authorized() {
        return this.#tls?.authorized ?? false;
    }
    get alpnProtocol() {
        return this.#tls?.alpn ?? false;
    }
    get localAddress() {
        return this.#local?.[0];
    }
    get localPort() {
        return this.#local?.[1];
    }
    get remoteAddress() {
        return this.#remote?.[0];
    }
    get remotePort() {
        return this.#remote?.[1];
    }
    get remoteFamily() {
        return this.#remote?.[2];
    }
    get bytesRead() {
        return this.#bytesRead;
    }
    get bytesWritten() {
        return this.#bytesWritten;
    }
    get readyState() {
        return this.#closed
            ? -1
            : this.#handle === null
              ? 0
              : this.#readEnded || this.#writeEnded
                ? 2
                : 1;
    }

    #call(event: Event, ...args: unknown[]) {
        const callback = this.#handlers[event];
        if (callback !== undefined) inContext(this.#context, callback, undefined, [this, ...args]);
    }
    #fail(error: unknown) {
        if (this.#closed) return;
        try {
            this.#call('error', error);
        } finally {
            this.#finish(error);
        }
    }
    #finish(error?: unknown) {
        if (this.#closed) return;
        this.#closed = true;
        if (this.#timer !== undefined) clearTimeout(this.#timer);
        this.#pending = undefined;
        this.#ending = undefined;
        if (this.#handle !== null) transport.closeSocket(this.#handle);
        this.#handle = null;
        try {
            this.#call('close', error);
        } finally {
            this.#onClose();
            this.#context = undefined;
        }
    }
    #touch() {
        if (this.#timer !== undefined) clearTimeout(this.#timer);
        this.#timer = undefined;
        if (!this.#closed && this.#seconds > 0) {
            this.#timer = setTimeout(() => {
                this.#timer = undefined;
                try {
                    this.#call('timeout');
                } catch (error) {
                    this.#fail(error);
                }
            }, this.#seconds * 1000);
            if (!this.#referenced) this.#timer.unref();
        }
    }
    static {
        failedHandshake = (socket, error) => socket.#fail(error);
        pendingHandshake = (socket, connection) => {
            socket.#handle = connection[0];
        };
        attach = (socket, connection) => {
            if (socket.#closed) {
                transport.closeSocket(connection[0]);
                return;
            }
            socket.#handle = connection[0];
            socket.#tls = connection[3];
            socket.#local = connection[1];
            socket.#remote = connection[2];
            transport.refSocket(socket.#handle, socket.#referenced);
            transport.hold(socket.#handle);
            socket.#touch();
            try {
                socket.#call('open');
            } catch (error) {
                socket.#fail(error);
                throw error;
            }
            socket.#pump();
        };
        connectFailed = (socket, error) => {
            if (socket.#closed) return;
            try {
                socket.#call('connectError', error);
            } finally {
                socket.#finish(error);
            }
        };
    }
    #pump() {
        if (
            this.#reading ||
            this.#closed ||
            this.#paused ||
            this.#readEnded ||
            this.#handle === null
        )
            return;
        this.#reading = true;
        observe(this.#readLoop(), (error) => this.#fail(error));
    }
    async #readLoop() {
        try {
            while (!this.#closed && !this.#paused && !this.#readEnded) {
                const data = this.#pending ?? (await transport.read(this.#handle));
                this.#pending = undefined;
                if (this.#closed) return;
                if (data === undefined) {
                    this.#readEnded = true;
                    this.#call('end');
                    if (!this.#allowHalfOpen && !this.#endRequested) this.end();
                    if (this.#writeEnded) this.#finish();
                    return;
                }
                if (this.#paused) {
                    this.#pending = data;
                    return;
                }
                this.#bytesRead += transport.length(data);
                this.#touch();
                this.#call('data', data);
            }
        } finally {
            this.#reading = false;
        }
    }
    #write(data: Uint8Array): number {
        const count = transport.write(this.#handle, data);
        this.#bytesWritten += count;
        if (count > 0) this.#touch();
        if (count < transport.length(data)) this.#wait();
        return count;
    }
    #wait() {
        if (this.#waiting || this.#closed) return;
        this.#waiting = true;
        observe(this.#drainLoop(), (error) => this.#fail(error));
    }
    async #drainLoop() {
        try {
            const ready = await transport.writable(this.#handle);
            this.#waiting = false;
            if (!ready || this.#closed) return;
            if (this.#endRequested) this.#flushEnd();
            else this.#call('drain');
        } finally {
            // A drain callback may have started a new wait; do not overwrite it.
        }
    }
    write(data: Payload): number {
        if (this.#closed || this.#handle === null || this.#endRequested) return 0;
        const view = transport.bytes(data);
        if (transport.length(view) === 0) return 0;
        try {
            return this.#write(view);
        } catch (error) {
            this.#fail(error);
            return 0;
        }
    }
    #flushEnd() {
        if (this.#closed || this.#writeEnded) return;
        if (this.#ending !== undefined) {
            const data = this.#ending;
            const count = this.#write(data);
            if (count < transport.length(data)) {
                this.#ending = transport.slice(data, count, transport.length(data));
                return;
            }
            this.#ending = undefined;
        }
        if (this.#shutdownPending) return;
        this.#shutdownPending = true;
        observe(this.#shutdown(), (error) => this.#fail(error));
    }
    async #shutdown() {
        await transport.shutdown(this.#handle);
        if (this.#closed) return;
        this.#writeEnded = true;
        if (this.#readEnded) this.#finish();
    }
    end(data?: Payload): void {
        if (this.#closed || this.#endRequested || this.#handle === null) return;
        if (data !== undefined) this.#ending = new Uint8Array(transport.bytes(data));
        this.#endRequested = true;
        try {
            this.#flushEnd();
        } catch (error) {
            this.#fail(error);
        }
    }
    terminate(): void {
        this.#finish();
    }
    pause(): this {
        this.#paused = true;
        return this;
    }
    resume(): this {
        this.#paused = false;
        this.#pump();
        return this;
    }
    timeout(seconds: number): this {
        if (!NumberIsFinite(seconds) || seconds < 0 || seconds * 1000 > 2147483647)
            throw new RangeError('Invalid timeout');
        this.#seconds = seconds;
        this.#touch();
        return this;
    }
    setNoDelay(enabled = true): this {
        if (this.#handle !== null) transport.noDelay(this.#handle, enabled);
        return this;
    }
    setKeepAlive(enabled = true, initialDelay = 0): this {
        if (!NumberIsInteger(initialDelay) || initialDelay < 0 || initialDelay > 0xffffffff)
            throw new RangeError('Invalid keepalive delay');
        if (this.#handle !== null) transport.keepAlive(this.#handle, enabled, initialDelay);
        return this;
    }
    ref(): this {
        this.#referenced = true;
        if (this.#handle !== null) transport.refSocket(this.#handle, true);
        this.#timer?.ref();
        return this;
    }
    unref(): this {
        this.#referenced = false;
        if (this.#handle !== null) transport.refSocket(this.#handle, false);
        this.#timer?.unref();
        return this;
    }
}

export class Server<T = unknown> {
    #handlers: SocketHandlers<T>;
    #halfOpen: boolean;
    #hostname: string;
    #port: number;
    #tlsOptions: TLSOptions | boolean | undefined;
    #tlsContext: PreparedTLS | undefined;
    #pendingTLS = 0;
    #handle: unknown = null;
    #stopping = false;
    #referenced = true;
    #sockets = new Set<Socket<T>>();
    #completion: ReturnType<typeof PromiseWithResolvers<void>> | undefined;
    #acceptDone = false;
    constructor(options: Options<T> = {}) {
        this.#handlers = handlers(options);
        this.#halfOpen = options.allowHalfOpen === true;
        this.#tlsOptions = options.tls;
        this.#hostname = options.hostname ?? '0.0.0.0';
        this.#port = options.port ?? 3000;
        transport.endpoint(this.#hostname, this.#port);
    }
    get hostname() {
        return this.#hostname;
    }
    get port() {
        return this.#port;
    }
    get listening() {
        return this.#handle !== null && !this.#stopping;
    }
    get pendingConnections() {
        return SetPrototypeGetSize(this.#sockets);
    }
    listen(options: Endpoint<T> = {}): this {
        if (this.#handle !== null) throw new TypeError('Server is already running or stopping');
        const tls = options.tls ?? this.#tlsOptions;
        this.#tlsContext = tls === undefined || tls === false ? undefined : prepare(tls, true);
        const binding = transport.bind(
            options.hostname ?? this.#hostname,
            options.port ?? this.#port,
        );
        const handle = binding[0];
        const address = binding[1];
        this.#handle = handle;
        this.#hostname = address[0];
        this.#port = address[1];
        this.#acceptDone = false;
        this.#stopping = false;
        this.#completion = PromiseWithResolvers<void>();
        // Observe rejection even if stop() is never called.
        observe(this.#completion.promise, noop);
        transport.refListener(handle, this.#referenced);
        observe(this.#accept(handle), (error) => {
            this.#stopping = true;
            transport.closeListener(handle);
            this.#acceptDone = true;
            this.#completion?.reject(error);
            this.#settle();
        });
        return this;
    }
    async #accept(handle: unknown) {
        while (!this.#stopping) {
            const connection = await transport.accept(handle);
            if (connection === undefined) break;
            if (this.#stopping) {
                transport.closeSocket(connection[0]);
                break;
            }
            if (this.#tlsContext !== undefined && this.#pendingTLS >= 128) {
                transport.closeSocket(connection[0]);
                continue;
            }
            const socket = new Socket<T>(
                token,
                this.#handlers,
                this.#halfOpen,
                undefined as T,
                () => {
                    SetPrototypeDelete(this.#sockets, socket);
                    this.#settle();
                },
            );
            SetPrototypeAdd(this.#sockets, socket);
            if (this.#tlsContext !== undefined) {
                this.#pendingTLS++;
                pendingHandshake(socket, connection);
                observe(this.#handshake(socket, connection, this.#tlsContext), (error) =>
                    failedHandshake(socket, error),
                );
            } else {
                try {
                    attach(socket, connection);
                } catch {
                    socket.terminate();
                }
            }
        }
        this.#acceptDone = true;
        this.#settle();
    }
    async #handshake(socket: Socket<T>, connection: Connection, tls: PreparedTLS) {
        let secured: Connection;
        try {
            secured = await transport.upgrade(connection, tls);
        } finally {
            this.#pendingTLS--;
        }
        attach(socket, secured);
    }
    #settle() {
        if (!this.#acceptDone || SetPrototypeGetSize(this.#sockets) !== 0) return;
        this.#handle = null;
        this.#stopping = false;
        this.#completion?.resolve();
    }
    stop(force = false): Promise<void> {
        if (this.#handle === null) return this.#completion?.promise ?? PromiseResolve(undefined);
        this.#stopping = true;
        transport.closeListener(this.#handle);
        if (force) {
            const iterator = SetPrototypeValues(this.#sockets);
            while (true) {
                const item = SetIteratorPrototypeNext(iterator);
                if (item.done) break;
                item.value.terminate();
            }
        }
        this.#settle();
        return this.#completion!.promise;
    }
    ref(): this {
        this.#referenced = true;
        if (this.#handle !== null && !this.#stopping) transport.refListener(this.#handle, true);
        return this;
    }
    unref(): this {
        this.#referenced = false;
        if (this.#handle !== null && !this.#stopping) transport.refListener(this.#handle, false);
        return this;
    }
}

export class Client<T = unknown> {
    #handlers: SocketHandlers<T>;
    #halfOpen: boolean;
    #hostname: string;
    #port: number;
    #tlsOptions: TLSOptions | boolean | undefined;
    constructor(options: Options<T> = {}) {
        this.#handlers = handlers(options);
        this.#halfOpen = options.allowHalfOpen === true;
        this.#tlsOptions = options.tls;
        this.#hostname = options.hostname ?? 'localhost';
        this.#port = options.port ?? 3000;
        transport.endpoint(this.#hostname, this.#port);
    }
    async connect(options: Endpoint<T> = {}): Promise<Socket<T>> {
        const socket = new Socket<T>(token, this.#handlers, this.#halfOpen, options.data as T);
        let connection: Connection;
        try {
            const host = options.hostname ?? this.#hostname;
            const tls = options.tls ?? this.#tlsOptions;
            const context = tls === undefined || tls === false ? undefined : prepare(tls, false);
            connection = await transport.connect(host, options.port ?? this.#port);
            if (context !== undefined) {
                pendingHandshake(socket, connection);
                connection = await transport.upgrade(connection, context, host);
            }
        } catch (error) {
            connectFailed(socket, error);
            throw error;
        }
        attach(socket, connection);
        return socket;
    }
}

/** Configure and start a server in one operation. */
export function listen<T = unknown>(options: Options<T> = {}): Server<T> {
    return new Server<T>(options).listen();
}

/** Configure a client and open one connection. */
export function connect<T = unknown>(options: Options<T> & Endpoint<T> = {}): Promise<Socket<T>> {
    return new Client<T>(options).connect(options);
}

export default { Server, Client, Socket, listen, connect };
