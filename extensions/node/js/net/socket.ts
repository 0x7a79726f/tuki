import { primordials } from 'tuki:core/primordials';
import { capture, inContext } from 'tuki:core/async_context';
import type { Context } from 'tuki:core/async_context';
import { Duplex } from 'node:stream';
import { enumerableMethods } from 'tuki:node-stream/core';
import { lookup as dnsLookup } from 'node:dns/promises';
import { setTimeout, clearTimeout } from 'node:timers';
import { codedError, invalidArgType } from 'tuki:node/errors';
import {
    bytes as tcpBytes,
    cancelConnect as tcpCancelConnect,
    closeSocket as tcpCloseSocket,
    hold as tcpHold,
    keepAlive as tcpKeepAlive,
    length as tcpLength,
    noDelay as tcpNoDelay,
    openReader as tcpOpenReader,
    readError as tcpReadError,
    refConnect as tcpRefConnect,
    refSocket as tcpRefSocket,
    shutdown as tcpShutdown,
    slice as tcpSlice,
    startConnect as tcpStartConnect,
    startConnectPath as tcpStartConnectPath,
    startReading as tcpStartReading,
    stopReading as tcpStopReading,
    upgrade as tcpUpgrade,
    writable as tcpWritable,
    write as tcpWrite,
} from 'tuki:tcp/private';
import type * as tcp from 'tuki:tcp/private';
import { platform } from 'tuki:node/process-core';
import { processUptime } from 'tuki:node/ops';
import { bufferConcat, bufferFrom, fromBytes } from 'tuki:node/buffer';
import type { PreparedTLS } from 'tuki:tls/private';
import {
    addressObject,
    BlockList,
    validateBlockList,
    checkBlockList,
    isIP,
    options,
    port,
    systemError,
    unsupported,
    getDefaultAutoSelectFamilyAttemptTimeout,
    normalizeAttemptTimeout,
} from 'tuki:node-net/common';

const {
    ArrayIsArray,
    Error,
    NumberIsFinite,
    PromiseWithResolvers,
    PromisePrototypeThen,
    MathCeil,
    MathMax,
    MathMin,
    MathFloor,
    ReflectApply,
    TypeError,
} = primordials;
const noop = () => {};
// Milliseconds on a monotonic clock.
function monotonicNow(): number {
    return processUptime() * 1000;
}
function closedError() {
    return codedError(Error, 'ERR_SOCKET_CLOSED', 'Socket is closed');
}

let upgradeSocket: (
    target: Socket,
    source: Socket,
    context: PreparedTLS,
    host: string | undefined,
    emitSecureConnect: boolean,
) => void;
let configureTLS: (socket: Socket, context: PreparedTLS) => void;
let tlsInfo: (socket: Socket) => tcp.TLSInfo | undefined;
let acceptSocket: (
    socket: Socket,
    connection: tcp.Connection | tcp.PipeConnection,
    onClose: () => void,
) => void;

export class Socket extends Duplex {
    connecting = false;
    pending = true;
    server: any = null;
    _server: any = null;
    #handle: unknown = null;
    #pendingConnect: unknown = null;
    #handshake: unknown = null;
    #connectHost: string | undefined;
    #blockList: BlockList | undefined;
    #readerOpen = false;
    #readerStopped: Promise<void> | undefined;
    #upgradeTarget: Socket | undefined;
    #upgradeSource: Socket | undefined;
    #upgradePrefix: Uint8Array[] = [];
    #upgradeWrites: ReturnType<typeof PromiseWithResolvers<void>> | undefined;
    #tls: PreparedTLS | undefined;
    #tlsInfo: tcp.TLSInfo | undefined;
    #ready = PromiseWithResolvers();
    #context: Context;
    #local: tcp.Address | undefined;
    #remote: tcp.Address | undefined;
    #readBytes = 0;
    #writtenBytes = 0;
    #activeWritten = 0;
    #referenced = true;
    #noDelay: boolean | undefined;
    #keepAlive: [boolean, number] | undefined;
    #timeout = 0;
    #timer: ReturnType<typeof setTimeout> | undefined;
    #pipeEndTimer: ReturnType<typeof setTimeout> | undefined;
    #timerDue = 0;
    #timerContext: Context | undefined;
    #lastActivity = 0;
    #onClose = noop;

    constructor(opts: any = {}) {
        if (opts === null || typeof opts !== 'object')
            throw invalidArgType('options', 'of type object', opts);
        validateBlockList(opts.blockList);
        if (opts.fd !== undefined) unsupported('Socket file descriptors');
        super({
            ...opts,
            allowHalfOpen: opts.allowHalfOpen === true,
            autoDestroy: true,
            objectMode: false,
            readableObjectMode: false,
            writableObjectMode: false,
            decodeStrings: true,
        });
        this.#context = capture();
        this.#blockList = opts.blockList;
        if (opts.noDelay !== undefined) this.setNoDelay(opts.noDelay);
        if (opts.keepAlive !== undefined)
            this.setKeepAlive(opts.keepAlive, opts.keepAliveInitialDelay);
        if (opts.timeout !== undefined) this.setTimeout(opts.timeout);
    }
    get localAddress() {
        return this.#local?.[0];
    }
    get localPort() {
        return this.#local?.[1];
    }
    get localFamily() {
        return this.#local?.[2];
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
        return this.#readBytes;
    }
    get bytesWritten() {
        return this.#writtenBytes + this.writableLength;
    }
    get bufferSize() {
        return this.destroyed ? undefined : this.writableLength;
    }
    get timeout() {
        return this.#timeout;
    }
    get readyState() {
        if (this.connecting) return 'opening';
        if (this.destroyed || this.#handle === null) return 'closed';
        if (this.readable && this.writable) return 'open';
        if (this.readable) return 'readOnly';
        if (this.writable) return 'writeOnly';
        return 'closed';
    }
    address() {
        return this.#local === undefined ? {} : addressObject(this.#local);
    }
    #attach(connection: tcp.Connection | tcp.PipeConnection) {
        if (this.destroyed) {
            tcpCloseSocket(connection[0]);
            return;
        }
        this.#handle = connection[0];
        this.#tlsInfo = connection[3];
        this.#local = connection[1];
        this.#remote = connection[2];
        this.pending = false;
        this.connecting = false;
        tcpRefSocket(this.#handle, this.#referenced);
        tcpHold(this.#handle);
        if (this.#noDelay !== undefined) tcpNoDelay(this.#handle, this.#noDelay);
        if (this.#keepAlive !== undefined)
            tcpKeepAlive(this.#handle, this.#keepAlive[0], this.#keepAlive[1]);
        this.#ready.resolve(this.#handle);
        this.#touch();
    }
    static {
        upgradeSocket = (target, source, context, host, emitSecureConnect) =>
            target.#startUpgrade(source, context, host, emitSecureConnect);
        configureTLS = (socket, context) => {
            socket.#tls = context;
        };
        tlsInfo = (socket) => socket.#tlsInfo;
        acceptSocket = (socket, connection, onClose) => {
            socket.#onClose = onClose;
            socket.#attach(connection);
        };
    }
    connect(...args: any[]): this {
        if (this.connecting) return this;
        if (this.#handle !== null || this.destroyed) unsupported('Reconnecting an existing Socket');
        const parsed = options(args);
        const opts = parsed[0];
        const callback = parsed[1];
        validateBlockList(opts.blockList);
        if (opts.blockList !== undefined) this.#blockList = opts.blockList;
        if (opts.path !== undefined) {
            this.#connectPathWith(opts, callback);
            return this;
        }
        if (opts.port === undefined)
            throw codedError(
                TypeError,
                'ERR_MISSING_ARGS',
                'The port or path argument is required',
            );
        const targetPort = port(opts.port);
        const host = opts.host ?? 'localhost';
        if (typeof host !== 'string') throw invalidArgType('host', 'of type string', host);
        const family = opts.family === 'IPv4' ? 4 : opts.family === 'IPv6' ? 6 : (opts.family ?? 0);
        if (family !== 0 && family !== 4 && family !== 6)
            throw codedError(TypeError, 'ERR_INVALID_ARG_VALUE', 'Invalid address family');
        const local = opts.localAddress ?? '';
        if (local !== '' && !isIP(local))
            throw codedError(TypeError, 'ERR_INVALID_IP_ADDRESS', 'Invalid localAddress');
        const localPort = opts.localPort === undefined ? 0 : port(opts.localPort, 'localPort');
        if (opts.lookup !== undefined && typeof opts.lookup !== 'function')
            throw invalidArgType('lookup', 'of type function', opts.lookup);
        if (opts.autoSelectFamily !== undefined && typeof opts.autoSelectFamily !== 'boolean')
            throw invalidArgType('autoSelectFamily', 'of type boolean', opts.autoSelectFamily);
        const attemptTimeout =
            opts.autoSelectFamilyAttemptTimeout === undefined
                ? getDefaultAutoSelectFamilyAttemptTimeout()
                : normalizeAttemptTimeout(opts.autoSelectFamilyAttemptTimeout);
        const selectFamily =
            opts.autoSelectFamily !== false &&
            family === 0 &&
            local === '' &&
            opts.lookup === undefined &&
            !isIP(host);
        if (opts.onread !== undefined) unsupported('Socket onread');
        if (opts.noDelay !== undefined) this.setNoDelay(opts.noDelay);
        if (opts.keepAlive !== undefined)
            this.setKeepAlive(opts.keepAlive, opts.keepAliveInitialDelay);
        if (opts.timeout !== undefined) this.setTimeout(opts.timeout);
        if (callback !== undefined) this.once('connect', callback as any);
        this.connecting = true;
        this.#connectHost = host;
        this.#context = capture();
        this.#touch();
        PromisePrototypeThen(
            this.#connect(
                host,
                targetPort,
                local,
                localPort,
                family,
                opts.lookup,
                selectFamily ? attemptTimeout : 0,
            ),
            noop,
            (error) => {
                if (!this.destroyed) this.destroy(systemError(error, 'connect', host, targetPort));
            },
        );
        return this;
    }
    #connectPathWith(opts: any, callback: Function | undefined) {
        const path = opts.path;
        if (typeof path !== 'string') throw invalidArgType('options.path', 'of type string', path);
        if (this.#tls !== undefined) unsupported('TLS over IPC sockets');
        if (opts.onread !== undefined) unsupported('Socket onread');
        if (opts.timeout !== undefined) this.setTimeout(opts.timeout);
        if (callback !== undefined) this.once('connect', callback as any);
        this.connecting = true;
        this.#context = capture();
        this.#touch();
        PromisePrototypeThen(this.#connectPath(path), noop, (error) => {
            if (!this.destroyed) this.destroy(systemError(error, 'connect', path));
        });
    }
    async #connectPath(path: string) {
        const pending = tcpStartConnectPath(path, this.#referenced);
        this.#pendingConnect = pending.handle;
        const connection = await pending.result;
        this.#pendingConnect = null;
        if (connection === undefined) return;
        if (this.destroyed) {
            tcpCloseSocket(connection[0]);
            return;
        }
        this.#attach(connection);
        this.emit('connect');
        if (!this.destroyed) this.emit('ready');
        if (!this.destroyed && this.readableFlowing !== false) this.read(0);
    }
    async #connect(
        host: string,
        targetPort: number,
        local: string,
        localPort: number,
        family: number,
        lookup: Function | undefined,
        attemptTimeout: number,
    ) {
        let address = host;
        let selectedFamily = family;
        if (lookup !== undefined && !isIP(host)) {
            const result = PromiseWithResolvers<[string, number]>();
            try {
                ReflectApply(lookup, undefined, [
                    host,
                    { family, hints: 0, all: false },
                    (error, ip, actualFamily) => {
                        if (error) {
                            result.reject(error);
                            return;
                        }
                        this.emit('lookup', null, ip, actualFamily, host);
                        if (!isIP(ip)) {
                            result.reject(
                                codedError(
                                    TypeError,
                                    'ERR_INVALID_IP_ADDRESS',
                                    'Invalid lookup address',
                                ),
                            );
                            return;
                        }
                        result.resolve([ip, actualFamily]);
                    },
                ]);
            } catch (error) {
                result.reject(error);
            }
            [address, selectedFamily] = await result.promise;
        }
        if (this.#blockList !== undefined) {
            if (!isIP(address)) {
                const resolved = await dnsLookup(address, { family: selectedFamily, all: false });
                address = resolved.address;
                selectedFamily = resolved.family;
            }
            const ipFamily = isIP(address);
            if (!ipFamily)
                throw codedError(TypeError, 'ERR_INVALID_IP_ADDRESS', 'Invalid lookup address');
            if (checkBlockList(this.#blockList, address, ipFamily === 6 ? 'ipv6' : 'ipv4'))
                throw codedError(Error, 'ERR_IP_BLOCKED', 'IP address is blocked');
        }
        if (this.destroyed) return;
        const pending = tcpStartConnect(
            address,
            targetPort,
            local,
            localPort,
            selectedFamily,
            this.#referenced,
            attemptTimeout,
        );
        this.#pendingConnect = pending.handle;
        let connection = await pending.result;
        this.#pendingConnect = null;
        if (connection === undefined) return;
        if (this.destroyed) {
            tcpCloseSocket(connection[0]);
            return;
        }
        if (this.#tls !== undefined) {
            this.#handshake = connection[0];
            tcpRefSocket(this.#handshake, this.#referenced);
            try {
                connection = await tcpUpgrade(connection, this.#tls, host);
            } finally {
                this.#handshake = null;
            }
            if (this.destroyed) {
                tcpCloseSocket(connection[0]);
                return;
            }
        }
        this.#attach(connection);
        this.emit('connect');
        if (this.#tls !== undefined && !this.destroyed) this.emit('secureConnect');
        if (!this.destroyed) this.emit('ready');
        if (!this.destroyed && this.readableFlowing !== false) this.read(0);
    }
    #startUpgrade(
        source: Socket,
        context: PreparedTLS,
        host: string | undefined,
        emitSecureConnect: boolean,
    ) {
        if (!(source instanceof Socket)) throw invalidArgType('socket', 'a net.Socket', source);
        if (
            source === this ||
            source.destroyed ||
            source.connecting ||
            source.#handle === null ||
            source.#tls !== undefined ||
            source.#tlsInfo !== undefined ||
            source.#upgradeTarget !== undefined ||
            source.writableEnded ||
            source._readableState.ended
        )
            throw codedError(
                Error,
                'ERR_INVALID_STATE',
                'STARTTLS requires a connected, open plaintext socket',
            );
        if (
            source.readableEncoding ||
            source._readableState.pipes.length !== 0 ||
            source._readableState.objectMode ||
            source.writableCorked !== 0
        )
            throw codedError(
                Error,
                'ERR_INVALID_STATE',
                'STARTTLS requires an uncorked byte stream without active pipes or a decoder',
            );
        if (this.destroyed || this.connecting || this.#handle !== null)
            throw codedError(Error, 'ERR_INVALID_STATE', 'TLS socket is already active');
        const name =
            context.servername ??
            host ??
            source.#connectHost ??
            source.remoteAddress ??
            'localhost';
        const handle = source.#handle;
        this.#tls = context;
        this.#upgradeSource = source;
        this.#handshake = handle;
        this.#referenced = source.#referenced;
        this.#local = source.#local;
        this.#remote = source.#remote;
        this.#context = capture();
        this.connecting = true;
        this.#touch();
        // Install the guard before any await or callback. Old read/write APIs must
        // never start another plaintext operation after this point.
        source.#upgradeTarget = this;
        source._readableState.flowing = false;
        if (source.#timer !== undefined) clearTimeout(source.#timer);
        source.#timer = undefined;
        // The stream queue contains bytes that have not been delivered to JS.
        // Preserve them verbatim; they may already contain the TLS ClientHello.
        const queue = source._readableState.queue;
        for (let i = 0; i < queue.length; i++) source.#upgradePrefix[i] = queue[i];
        queue.length = 0;
        source._readableState.length = 0;
        if (source._writableState.active || source._writableState.queue.length !== 0) {
            source.#upgradeWrites = PromiseWithResolvers<void>();
            PromisePrototypeThen(source.#upgradeWrites.promise, noop, noop);
        }
        // Chunks the reader already read reach #onRead before this settles, and are kept
        // in the upgrade prefix.
        source.#readerStopped = tcpStopReading(handle);
        PromisePrototypeThen(
            this.#upgrade(source, context, name, emitSecureConnect),
            noop,
            (error) => {
                if (!this.destroyed) this.destroy(systemError(error));
            },
        );
    }
    async #upgrade(source: Socket, context: PreparedTLS, host: string, emitSecureConnect: boolean) {
        // Wait for the read task to relinquish its native Arc and capture any
        // bytes that raced the cancellation. Complete existing plaintext writes
        // before emitting or consuming any TLS records.
        await source.#readerStopped;
        if (source.#upgradeWrites !== undefined) await source.#upgradeWrites.promise;
        if (this.destroyed || source.destroyed) return;
        const handle = source.#handle;
        if (handle === null || source.#local === undefined || source.#remote === undefined)
            throw closedError();
        const prefix = bufferConcat(source.#upgradePrefix);
        source.#upgradePrefix = [];
        source.#handle = null;
        let connection: tcp.Connection;
        try {
            connection = await tcpUpgrade(
                [handle, source.#local, source.#remote],
                context,
                host,
                prefix,
            );
        } finally {
            this.#handshake = null;
        }
        if (this.destroyed || source.destroyed) {
            tcpCloseSocket(connection[0]);
            return;
        }
        this.#attach(connection);
        this.emit('secure');
        if (emitSecureConnect && !this.destroyed) this.emit('secureConnect');
        if (!this.destroyed) this.emit('ready');
        if (!this.destroyed && this.readableFlowing !== false) this.read(0);
    }
    #settleUpgradeWrites(error?: unknown) {
        const pending = this.#upgradeWrites;
        if (pending === undefined) return;
        if (
            error !== undefined ||
            (!this._writableState.active && this._writableState.queue.length === 0)
        ) {
            this.#upgradeWrites = undefined;
            if (error !== undefined) pending.reject(error);
            else pending.resolve();
        }
    }
    read(size?: number): any {
        if (this.#upgradeTarget !== undefined) return null;
        return super.read(size);
    }
    resume(): this {
        if (this.#upgradeTarget !== undefined) return this;
        return super.resume();
    }
    write(chunk: any, encoding?: any, callback?: any): boolean {
        if (this.#upgradeTarget !== undefined)
            throw codedError(
                Error,
                'ERR_INVALID_STATE',
                'Plaintext socket has been upgraded to TLS',
            );
        return super.write(chunk, encoding, callback);
    }
    end(chunk?: any, encoding?: any, callback?: any): this {
        if (this.#upgradeTarget !== undefined)
            throw codedError(
                Error,
                'ERR_INVALID_STATE',
                'Plaintext socket has been upgraded to TLS',
            );
        return super.end(chunk, encoding, callback);
    }
    async #getHandle() {
        if (this.#handle !== null) return this.#handle;
        if (!this.connecting) throw closedError();
        const handle = await this.#ready.promise;
        if (handle === null || this.destroyed) throw closedError();
        return handle;
    }
    #idleTimeoutActive(): boolean {
        return (
            this.#timeout > 0 &&
            this.#upgradeTarget === undefined &&
            !this.destroyed &&
            (this.connecting || this.#handle !== null)
        );
    }
    // Records activity for the idle timeout. Sockets are active several times per request,
    // and creating a timer each time is expensive, so like Node this keeps a pending timer.
    // When it fires, it waits again if the socket was active in the meantime. A timer left
    // pending after setTimeout(0) does not change liveness, because it is only referenced
    // while the open socket is.
    #touch() {
        if (!this.#idleTimeoutActive()) return;

        const now = monotonicNow();
        const due = now + MathMin(this.#timeout, 2147483647);

        this.#lastActivity = now;

        if (
            this.#timer === undefined ||
            this.#timerDue > due ||
            this.#timerContext !== this.#context
        ) {
            this.#armIdleTimer(now, due);
        }
    }
    #armIdleTimer(now: number, due: number) {
        if (this.#timer !== undefined) clearTimeout(this.#timer);

        this.#timerDue = due;
        this.#timerContext = this.#context;
        this.#timer = inContext(this.#context, setTimeout, undefined, [
            () => {
                this.#timer = undefined;

                if (!this.#idleTimeoutActive()) return;

                const current = monotonicNow();
                const idleDue = this.#lastActivity + MathMin(this.#timeout, 2147483647);

                if (idleDue > current) {
                    this.#armIdleTimer(current, idleDue);
                    return;
                }

                this.emit('timeout');
            },
            MathMax(1, MathCeil(due - now)),
        ]);
        if (!this.#referenced) this.#timer?.unref();
    }
    _read(_size: number) {
        if (
            this.#upgradeTarget !== undefined ||
            this.destroyed ||
            (!this.connecting && this.#handle === null)
        ) {
            this._readableState.reading = false;
            return;
        }

        const handle = this.#handle;

        if (handle !== null) {
            this.#startReading(handle);
            return;
        }

        PromisePrototypeThen(
            this.#ready.promise,
            (ready) => {
                if (ready !== null && !this.destroyed && this.#upgradeTarget === undefined) {
                    this.#startReading(ready);
                }
            },
            noop,
        );
    }
    // The native reader reads one chunk per request and passes it to #onRead in the
    // socket's async context. It reads at most 64 KiB at a time, like libuv.
    #startReading(handle: unknown) {
        if (!this.#readerOpen) {
            this.#readerOpen = true;
            inContext(this.#context, tcpOpenReader, undefined, [
                handle,
                (event: tcp.ReadEvent) => this.#onRead(event),
            ]);
        }

        tcpStartReading(handle);
    }
    #onRead(event: tcp.ReadEvent) {
        if (this.destroyed) return;

        if (this.#upgradeTarget !== undefined) {
            this._readableState.reading = false;

            if (event !== undefined && !ArrayIsArray(event)) {
                this.#upgradePrefix[this.#upgradePrefix.length] = event;
            }

            return;
        }

        if (event === undefined) {
            this.push(null);
            // Like Node's onStreamRead, read once more so 'end' is emitted (and the socket
            // can auto-destroy) even when nobody consumes the readable side.
            this.read(0);
            return;
        }

        if (ArrayIsArray(event)) {
            this.destroy(systemError(tcpReadError(event)));
            return;
        }

        this.#readBytes += tcpLength(event);
        this.#touch();
        if (this.#pipeEndTimer !== undefined && this.#handle !== null) {
            this.#startPipeEndTimer(this.#handle);
        }
        // Each chunk is a new Uint8Array, so it can become a Buffer in place.
        this.push(fromBytes(event));
    }
    _write(chunk: any, encoding: any, callback: Function) {
        const complete = () => {
            try {
                callback();
            } finally {
                this.#settleUpgradeWrites();
            }
        };
        const fail = (error: unknown) => {
            try {
                callback(systemError(error));
            } finally {
                this.#settleUpgradeWrites(error);
            }
        };
        let pending: void | Promise<void>;
        try {
            const data = typeof chunk === 'string' ? bufferFrom(chunk, encoding) : tcpBytes(chunk);
            const handle = this.#handle;
            pending =
                handle === null ? this.#writeAfterConnect(data) : this.#writeReady(handle, data);
        } catch (error) {
            fail(error);
            return;
        }
        // Most connected socket writes fit in the kernel send buffer. Let the
        // Writable implementation defer callbacks, not a redundant Promise.
        if (pending === undefined) complete();
        else PromisePrototypeThen(pending, complete, fail);
    }
    async #writeAfterConnect(data: Uint8Array): Promise<void> {
        const handle = await this.#getHandle();
        await this.#writeReady(handle, data);
    }
    #writeReady(handle: unknown, data: Uint8Array): void | Promise<void> {
        if (this.destroyed) throw closedError();
        const size = tcpLength(data);
        const count = size === 0 ? 0 : tcpWrite(handle, data);
        this.#activeWritten = count;
        if (count > 0) this.#touch();
        if (count < size) return this.#continueWrite(handle, data, count, size);
        this.#writtenBytes += size;
        this.#activeWritten = 0;
    }
    async #continueWrite(
        handle: unknown,
        data: Uint8Array,
        offset: number,
        size: number,
    ): Promise<void> {
        while (offset < size) {
            if (!(await tcpWritable(handle)) || this.destroyed) throw closedError();
            const count = tcpWrite(handle, tcpSlice(data, offset, size));
            offset += count;
            this.#activeWritten = offset;
            if (count > 0) this.#touch();
        }
        this.#writtenBytes += size;
        this.#activeWritten = 0;
    }
    _final(callback: Function) {
        PromisePrototypeThen(
            this.#getHandle(),
            (handle) => {
                PromisePrototypeThen(
                    tcpShutdown(handle),
                    () => {
                        callback();
                        if (
                            platform === 'win32' &&
                            this.#local === undefined &&
                            !this.destroyed &&
                            !this.readableEnded
                        ) {
                            this.#startPipeEndTimer(handle);
                        }
                    },
                    // Node ignores the result of shutdown(): libuv runs it after the
                    // queued writes, and macOS reports ENOTCONN once the peer has closed.
                    () => callback(),
                );
            },
            (error) => callback(error),
        );
    }
    // Windows pipes have no shutdown(SHUT_WR). After end(), wait until the peer
    // has sent nothing for 50 ms, then close the handle and report EOF. This
    // matches libuv's eof_timer, which restarts whenever data arrives.
    #startPipeEndTimer(handle: unknown) {
        if (this.#pipeEndTimer !== undefined) clearTimeout(this.#pipeEndTimer);
        this.#pipeEndTimer = setTimeout(() => {
            this.#pipeEndTimer = undefined;
            if (this.destroyed) return;
            tcpCloseSocket(handle);
            this.#onRead(undefined);
        }, 50);
        // The socket's native hold owns runtime liveness.
        this.#pipeEndTimer.unref();
    }
    _destroy(error: any, callback: Function) {
        this.#settleUpgradeWrites(error ?? closedError());
        const target = this.#upgradeTarget;
        const source = this.#upgradeSource;
        this.#upgradeTarget = undefined;
        this.#upgradeSource = undefined;
        if (target !== undefined && !target.destroyed) target.destroy(error);
        this.connecting = false;
        this.pending = false;
        if (this.#timer !== undefined) clearTimeout(this.#timer);
        this.#timer = undefined;
        if (this.#pipeEndTimer !== undefined) clearTimeout(this.#pipeEndTimer);
        this.#pipeEndTimer = undefined;
        if (this.#pendingConnect !== null) tcpCancelConnect(this.#pendingConnect);
        this.#pendingConnect = null;
        if (this.#handshake !== null) tcpCloseSocket(this.#handshake);
        this.#handshake = null;
        if (this.#handle !== null) tcpCloseSocket(this.#handle);
        this.#handle = null;
        this.#writtenBytes += this.#activeWritten;
        this.#activeWritten = 0;
        this.#ready.resolve(null);
        if (source !== undefined) {
            source.#upgradeTarget = undefined;
            if (!source.destroyed) source.destroy();
        }
        callback(error);
    }
    // Node's close event carries a hadError boolean; the shared Stream emits no arguments.
    emit(name: any, ...args: any[]): boolean {
        if (name === 'close' && args.length === 0) {
            try {
                return super.emit(name, this.errored != null);
            } finally {
                const closed = this.#onClose;
                this.#onClose = noop;
                closed();
                this.#context = undefined;
            }
        }
        return super.emit(name, ...args);
    }
    setTimeout(timeout: number, callback?: Function): this {
        if (typeof timeout !== 'number' || !NumberIsFinite(timeout) || timeout < 0)
            throw codedError(TypeError, 'ERR_OUT_OF_RANGE', 'Invalid timeout');
        if (callback !== undefined && typeof callback !== 'function')
            throw invalidArgType('callback', 'of type function', callback);
        this.#timeout = timeout;
        if (callback !== undefined) {
            if (timeout === 0) this.removeListener('timeout', callback as any);
            else this.once('timeout', callback as any);
        }
        this.#touch();
        return this;
    }
    setNoDelay(enabled = true): this {
        this.#noDelay = !!enabled;
        if (this.#handle !== null) tcpNoDelay(this.#handle, this.#noDelay);
        return this;
    }
    setKeepAlive(enabled = false, initialDelay = 0): this {
        if (!NumberIsFinite(initialDelay) || initialDelay < 0) initialDelay = 0;
        this.#keepAlive = [!!enabled, MathMin(0xffffffff, MathFloor(initialDelay))];
        if (this.#handle !== null) tcpKeepAlive(this.#handle, ...this.#keepAlive);
        return this;
    }
    ref(): this {
        if (this.#upgradeTarget !== undefined) {
            this.#upgradeTarget.ref();
            return this;
        }
        this.#referenced = true;
        if (this.#handle !== null) tcpRefSocket(this.#handle, true);
        if (this.#pendingConnect !== null) tcpRefConnect(this.#pendingConnect, true);
        if (this.#handshake !== null) tcpRefSocket(this.#handshake, true);
        this.#timer?.ref();
        return this;
    }
    unref(): this {
        if (this.#upgradeTarget !== undefined) {
            this.#upgradeTarget.unref();
            return this;
        }
        this.#referenced = false;
        if (this.#handle !== null) tcpRefSocket(this.#handle, false);
        if (this.#pendingConnect !== null) tcpRefConnect(this.#pendingConnect, false);
        if (this.#handshake !== null) tcpRefSocket(this.#handshake, false);
        this.#timer?.unref();
        return this;
    }
    destroySoon(): void {
        if (this.writableFinished) this.destroy();
        else {
            this.once('finish', () => this.destroy());
            this.end();
        }
    }
}
// Node lists these methods in `for...in`.
enumerableMethods(Socket.prototype, [
    '_unrefTimer',
    '_final',
    'setTimeout',
    '_onTimeout',
    'setNoDelay',
    'setKeepAlive',
    'setTypeOfService',
    'getTypeOfService',
    'address',
    '_read',
    'end',
    'resetAndDestroy',
    'pause',
    'resume',
    'read',
    'destroySoon',
    '_destroy',
    '_reset',
    '_getpeername',
    '_getsockname',
    '_writeGeneric',
    '_writev',
    '_write',
    'connect',
    'ref',
    'unref',
]);

export { acceptSocket, configureTLS, tlsInfo, upgradeSocket };
