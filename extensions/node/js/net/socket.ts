import { primordials } from 'tuki:core/primordials';
import { capture, inContext } from 'tuki:core/async_context';
import type { Context } from 'tuki:core/async_context';
import { Duplex } from 'node:stream';
import { Buffer } from 'node:buffer';
import { setTimeout, clearTimeout } from 'node:timers';
import { codedError, invalidArgType } from 'tuki:node/errors';
import { queueNextTick } from 'tuki:node/ops';
import * as tcp from 'tuki:tcp/private';
import type { PreparedTLS } from 'tuki:tls/private';
import { addressObject, isIP, options, port, systemError, unsupported } from 'tuki:node-net/common';

const {
    Error,
    NumberIsFinite,
    NumberIsInteger,
    PromiseWithResolvers,
    PromisePrototypeThen,
    MathMin,
    MathFloor,
    ReflectApply,
    TypeError,
} = primordials;
const noop = () => {};
function closedError() {
    return codedError(Error, 'ERR_SOCKET_CLOSED', 'Socket is closed');
}

let configureTLS: (socket: Socket, context: PreparedTLS) => void;
let tlsInfo: (socket: Socket) => tcp.TLSInfo | undefined;
let acceptSocket: (socket: Socket, connection: tcp.Connection, onClose: () => void) => void;

export class Socket extends Duplex {
    connecting = false;
    pending = true;
    server: any = null;
    _server: any = null;
    #handle: unknown = null;
    #pendingConnect: unknown = null;
    #handshake: unknown = null;
    #tls: PreparedTLS | undefined;
    #tlsInfo: tcp.TLSInfo | undefined;
    #ready = PromiseWithResolvers<unknown>();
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
    #onClose = noop;

    constructor(opts: any = {}) {
        if (opts === null || typeof opts !== 'object')
            throw invalidArgType('options', 'of type object', opts);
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
    #attach(connection: tcp.Connection) {
        if (this.destroyed) {
            tcp.closeSocket(connection[0]);
            return;
        }
        this.#handle = connection[0];
        this.#tlsInfo = connection[3];
        this.#local = connection[1];
        this.#remote = connection[2];
        this.pending = false;
        this.connecting = false;
        tcp.refSocket(this.#handle, this.#referenced);
        tcp.hold(this.#handle);
        if (this.#noDelay !== undefined) tcp.noDelay(this.#handle, this.#noDelay);
        if (this.#keepAlive !== undefined)
            tcp.keepAlive(this.#handle, this.#keepAlive[0], this.#keepAlive[1]);
        this.#ready.resolve(this.#handle);
        this.#touch();
    }
    static {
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
        const [opts, callback] = options(args);
        if (opts.path !== undefined) unsupported('IPC sockets');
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
        if (opts.onread !== undefined) unsupported('Socket onread');
        if (opts.noDelay !== undefined) this.setNoDelay(opts.noDelay);
        if (opts.keepAlive !== undefined)
            this.setKeepAlive(opts.keepAlive, opts.keepAliveInitialDelay);
        if (opts.timeout !== undefined) this.setTimeout(opts.timeout);
        if (callback !== undefined) this.once('connect', callback as any);
        this.connecting = true;
        this.#context = capture();
        this.#touch();
        PromisePrototypeThen(
            this.#connect(host, targetPort, local, localPort, family, opts.lookup),
            noop,
            (error) => {
                if (!this.destroyed) this.destroy(systemError(error, 'connect', host, targetPort));
            },
        );
        return this;
    }
    async #connect(
        host: string,
        targetPort: number,
        local: string,
        localPort: number,
        family: number,
        lookup?: Function,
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
        if (this.destroyed) return;
        const pending = tcp.startConnect(
            address,
            targetPort,
            local,
            localPort,
            selectedFamily,
            this.#referenced,
        );
        this.#pendingConnect = pending.handle;
        let connection = await pending.result;
        this.#pendingConnect = null;
        if (connection === undefined) return;
        if (this.destroyed) {
            tcp.closeSocket(connection[0]);
            return;
        }
        if (this.#tls !== undefined) {
            this.#handshake = connection[0];
            tcp.refSocket(this.#handshake, this.#referenced);
            try {
                connection = await tcp.upgrade(connection, this.#tls, host);
            } finally {
                this.#handshake = null;
            }
            if (this.destroyed) {
                tcp.closeSocket(connection[0]);
                return;
            }
        }
        this.#attach(connection);
        this.emit('connect');
        if (this.#tls !== undefined && !this.destroyed) this.emit('secureConnect');
        if (!this.destroyed) this.emit('ready');
        if (!this.destroyed && this.readableFlowing !== false) this.read(0);
    }
    async #getHandle() {
        if (this.#handle !== null) return this.#handle;
        if (!this.connecting) throw closedError();
        const handle = await this.#ready.promise;
        if (handle === null || this.destroyed) throw closedError();
        return handle;
    }
    #touch() {
        if (this.#timer !== undefined) clearTimeout(this.#timer);
        this.#timer = undefined;
        if (!this.destroyed && this.#timeout > 0 && (this.connecting || this.#handle !== null)) {
            this.#timer = inContext(this.#context, setTimeout, undefined, [
                () => {
                    this.#timer = undefined;
                    if (!this.destroyed) this.emit('timeout');
                },
                MathMin(this.#timeout, 2147483647),
            ]);
            if (!this.#referenced) this.#timer?.unref();
        }
    }
    _read(size: number) {
        if (this.destroyed || (!this.connecting && this.#handle === null)) {
            this._readableState.reading = false;
            return;
        }
        const task = inContext<Promise<void>>(this.#context, this.#readSocket, this, [size]);
        PromisePrototypeThen(task, noop, (error) => {
            if (!this.destroyed) this.destroy(systemError(error));
        });
    }
    async #readSocket(size: number) {
        const handle = await this.#getHandle();
        if (this.destroyed) return;
        const data = await tcp.read(handle, MathMin(size || 65536, 65536));
        if (this.destroyed) return;
        if (data === undefined) {
            this.push(null);
            return;
        }
        this.#readBytes += tcp.length(data);
        this.#touch();
        this.push(Buffer.from(data.buffer, data.byteOffset, data.byteLength));
    }
    _write(chunk: any, encoding: any, callback: Function) {
        PromisePrototypeThen(
            this.#writeSocket(chunk, encoding),
            () => callback(),
            (error) => callback(systemError(error)),
        );
    }
    async #writeSocket(chunk: any, encoding: any) {
        const handle = await this.#getHandle();
        const data = typeof chunk === 'string' ? Buffer.from(chunk, encoding) : tcp.bytes(chunk);
        const size = tcp.length(data);
        let offset = 0;
        while (offset < size) {
            if (this.destroyed) throw closedError();
            const count = tcp.write(handle, tcp.slice(data, offset, size));
            offset += count;
            this.#activeWritten = offset;
            if (count > 0) this.#touch();
            if (offset < size && !(await tcp.writable(handle))) throw closedError();
        }
        this.#writtenBytes += size;
        this.#activeWritten = 0;
    }
    _final(callback: Function) {
        PromisePrototypeThen(
            this.#getHandle(),
            (handle) => {
                PromisePrototypeThen(
                    tcp.shutdown(handle),
                    () => callback(),
                    (error) => callback(systemError(error)),
                );
            },
            (error) => callback(error),
        );
    }
    _destroy(error: any, callback: Function) {
        this.connecting = false;
        this.pending = false;
        if (this.#timer !== undefined) clearTimeout(this.#timer);
        this.#timer = undefined;
        if (this.#pendingConnect !== null) tcp.cancelConnect(this.#pendingConnect);
        this.#pendingConnect = null;
        if (this.#handshake !== null) tcp.closeSocket(this.#handshake);
        this.#handshake = null;
        if (this.#handle !== null) tcp.closeSocket(this.#handle);
        this.#handle = null;
        this.#writtenBytes += this.#activeWritten;
        this.#activeWritten = 0;
        this.#ready.resolve(null);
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
        if (this.#handle !== null) tcp.noDelay(this.#handle, this.#noDelay);
        return this;
    }
    setKeepAlive(enabled = false, initialDelay = 0): this {
        if (!NumberIsFinite(initialDelay) || initialDelay < 0) initialDelay = 0;
        this.#keepAlive = [!!enabled, MathMin(0xffffffff, MathFloor(initialDelay))];
        if (this.#handle !== null) tcp.keepAlive(this.#handle, ...this.#keepAlive);
        return this;
    }
    ref(): this {
        this.#referenced = true;
        if (this.#handle !== null) tcp.refSocket(this.#handle, true);
        if (this.#pendingConnect !== null) tcp.refConnect(this.#pendingConnect, true);
        if (this.#handshake !== null) tcp.refSocket(this.#handshake, true);
        this.#timer?.ref();
        return this;
    }
    unref(): this {
        this.#referenced = false;
        if (this.#handle !== null) tcp.refSocket(this.#handle, false);
        if (this.#pendingConnect !== null) tcp.refConnect(this.#pendingConnect, false);
        if (this.#handshake !== null) tcp.refSocket(this.#handshake, false);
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
export { acceptSocket, configureTLS, tlsInfo };
