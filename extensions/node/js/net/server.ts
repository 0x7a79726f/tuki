import { primordials } from 'tuki:core/primordials';
import { EventEmitter } from 'node:events';
import { codedError, invalidArgType } from 'tuki:node/errors';
import {
    getWorker,
    registerClusterServer,
    unregisterClusterServer,
    releaseClusterEndpoint,
    requestSharedEndpoint,
    clusterServerBound,
    clusterServerListening,
} from 'tuki:node-stream/cluster-worker';
import { platform } from 'tuki:node/process-core';
import { queueNextTick } from 'tuki:node/ops';
import * as tcp from 'tuki:tcp/private';
import type { PreparedTLS } from 'tuki:tls/private';
import { Socket, acceptSocket } from 'tuki:node-net/socket';
import { options, port, addressObject, systemError, unsupported } from 'tuki:node-net/common';

const { Error, TypeError, NumberIsInteger, PromisePrototypeThen } = primordials;
const noop = () => {};
const Emitter = EventEmitter as any;

type TLSHooks = { socket: (options: any) => Socket; context: () => PreparedTLS };
let configureServerTLS: (server: Server, hooks: TLSHooks) => void;
export class Server extends Emitter {
    allowHalfOpen: boolean;
    pauseOnConnect: boolean;
    maxConnections: number | undefined;
    #opts: any;
    #tls: TLSHooks | undefined;
    #handle: unknown = null;
    #address: tcp.Address | undefined;
    #starting = false;
    #closing = false;
    #acceptDone = true;
    #referenced = true;
    #connections = 0;
    #pendingTLS = 0;
    #closeScheduled = false;
    #listenCallback: Function | undefined;
    constructor(opts: any = {}, listener?: Function) {
        super();
        if (typeof opts === 'function') {
            listener = opts;
            opts = {};
        }
        if (opts === null || typeof opts !== 'object')
            throw invalidArgType('options', 'of type object', opts);
        this.#opts = opts;
        this.allowHalfOpen = opts.allowHalfOpen === true;
        this.pauseOnConnect = opts.pauseOnConnect === true;
        if (listener !== undefined) this.on('connection', listener);
    }
    static {
        configureServerTLS = (server, hooks) => {
            server.#tls = hooks;
        };
    }
    get listening() {
        return this.#handle !== null && !this.#closing;
    }
    address() {
        return this.listening && this.#address ? addressObject(this.#address) : null;
    }
    listen(...args: any[]): this {
        if (this.#starting || this.#handle !== null || this.#closing || this.#closeScheduled)
            throw codedError(
                Error,
                'ERR_SERVER_ALREADY_LISTEN',
                'Listen method has been called more than once without closing',
            );
        const [opts, callback] = options(args, true);
        if (opts.path !== undefined || opts.fd !== undefined || opts.handle !== undefined)
            unsupported('IPC and inherited server handles');
        const shared =
            getWorker() !== undefined && opts.exclusive !== true && opts.reusePort !== true;
        const reusePort = shared || opts.reusePort === true;
        if (reusePort && platform !== 'linux' && platform !== 'darwin') {
            unsupported('Server reusePort on this platform');
        }
        if (opts.signal !== undefined) unsupported('Server listen signal');
        const p = port(opts.port ?? 0);
        const host = opts.host ?? '::';
        if (typeof host !== 'string') throw invalidArgType('host', 'of type string', host);
        let backlog = opts.backlog ?? 511;
        if (!NumberIsInteger(backlog) || backlog < 0 || backlog > 0x7fffffff)
            throw codedError(TypeError, 'ERR_OUT_OF_RANGE', 'Invalid backlog');
        if (backlog === 0) backlog = 511;
        registerClusterServer(this);
        this.#listenCallback = callback;
        if (callback !== undefined) this.once('listening', callback);
        this.#starting = true;
        this.#acceptDone = false;
        PromisePrototypeThen(
            this.#listen(
                host,
                p,
                backlog,
                opts.ipv6Only === true,
                opts.host === undefined,
                shared,
                reusePort,
            ),
            noop,
            (error) => {
                this.#starting = false;
                this.#acceptDone = true;
                unregisterClusterServer(this, error);
                if (this.#closing) {
                    this.#settle();
                    return;
                }
                if (callback !== undefined) this.removeListener('listening', callback);
                this.#listenCallback = undefined;
                queueNextTick(() => this.emit('error', systemError(error, 'listen', host, p)));
            },
        );
        return this;
    }
    async #listen(
        host: string,
        p: number,
        backlog: number,
        ipv6Only: boolean,
        fallback: boolean,
        shared: boolean,
        reusePort: boolean,
    ) {
        if (shared) {
            const endpoint = await requestSharedEndpoint(this, host, p, ipv6Only);
            host = endpoint.host;
            p = endpoint.port;
            fallback = fallback && endpoint.leader;
        }
        let bound: tcp.Listener;
        try {
            bound = await tcp.bindOptions(host, p, backlog, ipv6Only, reusePort);
        } catch (error) {
            if (!fallback) throw error;
            bound = await tcp.bindOptions('0.0.0.0', p, backlog, false, reusePort);
        }
        this.#starting = false;
        const [handle, address] = bound;
        this.#handle = handle;
        this.#address = address;
        clusterServerBound(this, address);
        if (this.#closing) {
            tcp.closeListener(handle);
            this.#handle = null;
            this.#acceptDone = true;
            this.#settle();
            return;
        }
        tcp.refListener(handle, this.#referenced);
        // Start the accept task before delivering listening; this preserves liveness
        // even when a listener immediately calls close() or unref().
        PromisePrototypeThen(this.#accept(handle), noop, (error) => {
            if (this.#handle === handle) {
                tcp.closeListener(handle);
                this.#handle = null;
                unregisterClusterServer(this, error);
            }
            this.#acceptDone = true;
            this.#settle();
            queueNextTick(() => this.emit('error', systemError(error)));
        });
        queueNextTick(() => {
            if (this.listening) {
                this.#listenCallback = undefined;
                this.emit('listening');
                if (shared) clusterServerListening(address);
            }
        });
    }
    async #accept(handle: unknown) {
        while (!this.#closing && this.#handle === handle) {
            const connection = await tcp.accept(handle);
            if (connection === undefined) break;
            if (this.#closing || this.#handle !== handle) {
                tcp.closeSocket(connection[0]);
                break;
            }
            if (this.maxConnections !== undefined && this.#connections >= this.maxConnections) {
                tcp.closeSocket(connection[0]);
                const local = connection[1],
                    remote = connection[2];
                this.emit('drop', {
                    localAddress: local[0],
                    localPort: local[1],
                    localFamily: local[2],
                    remoteAddress: remote[0],
                    remotePort: remote[1],
                    remoteFamily: remote[2],
                });
                continue;
            }
            if (this.#tls !== undefined && this.#pendingTLS >= 128) {
                tcp.closeSocket(connection[0]);
                continue;
            }
            const options = {
                allowHalfOpen: this.allowHalfOpen,
                highWaterMark: this.#opts.highWaterMark,
                noDelay: this.#opts.noDelay,
                keepAlive: this.#opts.keepAlive,
                keepAliveInitialDelay: this.#opts.keepAliveInitialDelay,
            };
            const socket =
                this.#tls === undefined ? new Socket(options) : this.#tls.socket(options);
            socket.server = this;
            socket._server = this;
            this.#connections++;
            if (this.#tls !== undefined) {
                this.#pendingTLS++;
                PromisePrototypeThen(
                    this.#secureConnection(socket, connection, this.#tls),
                    noop,
                    (error) => {
                        queueNextTick(() => {
                            throw error;
                        });
                    },
                );
            } else {
                this.#deliver(socket, connection, 'connection');
            }
        }
        this.#acceptDone = true;
        this.#settle();
    }
    async #secureConnection(socket: Socket, connection: tcp.Connection, hooks: TLSHooks) {
        let secured: tcp.Connection;
        try {
            secured = await tcp.upgrade(connection, hooks.context());
        } catch (error) {
            tcp.closeSocket(connection[0]);
            this.#connections--;
            this.#settle();
            this.emit('tlsClientError', systemError(error), socket);
            return;
        } finally {
            this.#pendingTLS--;
        }
        try {
            this.#deliver(socket, secured, 'secureConnection');
        } catch (error) {
            socket.destroy(error);
        }
    }
    #deliver(socket: Socket, connection: tcp.Connection, event: string) {
        try {
            acceptSocket(socket, connection, () => {
                this.#connections--;
                this.#settle();
            });
        } catch (error) {
            socket.destroy(error);
            return;
        }
        if (this.pauseOnConnect) socket.pause();
        this.emit(event, socket);
        if (!socket.destroyed && !this.pauseOnConnect && socket.readableFlowing !== false)
            socket.read(0);
    }
    close(callback?: Function): this {
        if (callback !== undefined && typeof callback !== 'function')
            throw invalidArgType('callback', 'of type function', callback);
        if (!this.#starting && this.#handle === null && !this.#closing) {
            if (callback !== undefined)
                queueNextTick(() =>
                    callback(codedError(Error, 'ERR_SERVER_NOT_RUNNING', 'Server is not running.')),
                );
            return this;
        }
        if (callback !== undefined) this.once('close', callback);
        this.#closing = true;
        if (this.#listenCallback !== undefined)
            this.removeListener('listening', this.#listenCallback);
        this.#listenCallback = undefined;
        if (this.#handle !== null) {
            tcp.closeListener(this.#handle);
            this.#handle = null;
            releaseClusterEndpoint(this);
        }
        this.#settle();
        return this;
    }
    #settle() {
        if (
            !this.#closing ||
            !this.#acceptDone ||
            this.#starting ||
            this.#connections !== 0 ||
            this.#closeScheduled
        )
            return;
        this.#closeScheduled = true;
        queueNextTick(() => {
            this.#closeScheduled = false;
            this.#closing = false;
            this.#address = undefined;
            unregisterClusterServer(this);
            this.emit('close');
        });
    }
    getConnections(callback: Function): void {
        if (typeof callback !== 'function')
            throw invalidArgType('callback', 'of type function', callback);
        queueNextTick(() => callback(null, this.#connections));
    }
    ref(): this {
        this.#referenced = true;
        if (this.#handle !== null) tcp.refListener(this.#handle, true);
        return this;
    }
    unref(): this {
        this.#referenced = false;
        if (this.#handle !== null) tcp.refListener(this.#handle, false);
        return this;
    }
}

export { configureServerTLS };
