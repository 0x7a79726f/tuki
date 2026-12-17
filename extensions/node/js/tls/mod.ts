import { primordials } from 'tuki:core/primordials';
import { Socket, configureTLS, tlsInfo, upgradeSocket } from 'tuki:node-net/socket';
import { Server as NetServer, configureServerTLS } from 'tuki:node-net/server';
import { options as netOptions } from 'tuki:node-net/common';
import { prepare } from 'tuki:tls/private';
import type { TLSOptions, PreparedTLS } from 'tuki:tls/private';
import { bufferFrom } from 'tuki:node/buffer';
import { codedError, invalidArgType } from 'tuki:node/errors';

const { Error, ObjectFreeze, StringPrototypeStartsWith, StringPrototypeSlice } = primordials;
export const DEFAULT_MIN_VERSION = 'TLSv1.2';
export const DEFAULT_MAX_VERSION = 'TLSv1.3';

let contextFor: (context: SecureContext, server: boolean, overrides: any) => PreparedTLS;
export class SecureContext {
    #options: TLSOptions;
    #client: PreparedTLS | undefined;
    #server: PreparedTLS | undefined;
    constructor(options: TLSOptions = {}) {
        if (options === null || typeof options !== 'object')
            throw invalidArgType('options', 'of type object', options);
        this.#options = ObjectFreeze({ ...options });
        // Validate eagerly and prepare the context once. A client identity can
        // also be used as a server identity; the server policy is separate.
        this.#client = prepare(this.#options, false);
    }
    static {
        contextFor = (context, server, overrides) => {
            // Per-connection verification settings override the stored policy.
            // Never silently reuse a permissive context for a stricter request.
            for (const name of [
                'key',
                'cert',
                'ca',
                'rejectUnauthorized',
                'requestCert',
                'minVersion',
                'maxVersion',
                'servername',
                'serverName',
                'ALPNProtocols',
                'handshakeTimeout',
                'pfx',
                'passphrase',
                'ciphers',
                'sigalgs',
                'secureProtocol',
                'secureOptions',
                'dhparam',
                'ecdhCurve',
                'SNICallback',
                'checkServerIdentity',
                'session',
                'crl',
                'pskCallback',
            ]) {
                if (overrides[name] !== undefined)
                    return prepare({ ...context.#options, ...overrides }, server);
            }
            return server
                ? (context.#server ??= prepare(context.#options, true))
                : context.#client!;
        };
    }
}
export function createSecureContext(options: TLSOptions = {}): SecureContext {
    return new SecureContext(options);
}
function unsupported(message: string): never {
    throw codedError(Error, 'ERR_NOT_IMPLEMENTED', message);
}
function context(options: any, server: boolean): PreparedTLS {
    if (options.secureContext !== undefined) {
        if (!(options.secureContext instanceof SecureContext))
            throw invalidArgType('secureContext', 'a SecureContext', options.secureContext);
        // The peer name and handshake timeout are per connection, not part of a
        // reusable certificate context.
        return contextFor(options.secureContext, server, options);
    }
    return prepare(options, server);
}

export class TLSSocket extends Socket {
    readonly encrypted = true;
    #options: any;
    constructor(socket?: Socket | null, options: any = {}) {
        super(options);
        this.#options = options;
        if (socket != null)
            upgradeSocket(
                this,
                socket,
                context(options, options.isServer === true),
                options.host,
                false,
            );
    }
    get authorized(): boolean {
        return tlsInfo(this)?.authorized ?? false;
    }
    get authorizationError(): string | null {
        const info = tlsInfo(this);
        return info && !info.authorized && info.peerCertificate
            ? 'CERTIFICATE_VERIFICATION_DISABLED'
            : null;
    }
    get alpnProtocol(): string | false {
        return tlsInfo(this)?.alpn ?? false;
    }
    get servername(): string | false {
        return tlsInfo(this)?.servername || false;
    }
    getProtocol(): string | null {
        return tlsInfo(this)?.protocol || null;
    }
    getCipher() {
        const info = tlsInfo(this);
        if (!info) return {};
        const name = StringPrototypeStartsWith(info.cipher, 'TLS13_')
            ? 'TLS_' + StringPrototypeSlice(info.cipher, 6)
            : info.cipher;
        return { name, standardName: name, version: info.protocol };
    }
    getPeerCertificate(_detailed = false) {
        const certificate = tlsInfo(this)?.peerCertificate;
        return certificate === undefined ? {} : { raw: bufferFrom(certificate) };
    }
    disableRenegotiation(): void {}
    renegotiate(_options: any, callback?: Function): boolean {
        if (callback)
            callback(
                codedError(Error, 'ERR_NOT_IMPLEMENTED', 'TLS renegotiation is not supported'),
            );
        return false;
    }
    isSessionReused(): boolean {
        return tlsInfo(this)?.resumed ?? false;
    }
    connect(...args: any[]): this {
        const parsed = netOptions(args);
        const opts = parsed[0];
        const callback = parsed[1];
        const options = { ...this.#options, ...opts };
        const prepared = context(options, false);
        if (callback !== undefined) this.once('secureConnect', callback as any);
        if (options.socket !== undefined) {
            upgradeSocket(this, options.socket, prepared, options.host, true);
            return this;
        }
        configureTLS(this, prepared);
        return super.connect(options);
    }
}
export class Server extends NetServer {
    #context: PreparedTLS;
    constructor(options: any = {}, listener?: Function) {
        if (typeof options === 'function') {
            listener = options;
            options = {};
        }
        super(options);
        this.#context = context(options, true);
        configureServerTLS(this, {
            socket: (opts) => new TLSSocket(null, opts),
            context: () => this.#context,
        });
        if (listener !== undefined) this.on('secureConnection', listener);
    }
    setSecureContext(options: TLSOptions): void {
        this.#context = context(options, true);
    }
    addContext(_hostname: string, _context: SecureContext | TLSOptions): void {
        unsupported('SNI certificate selection is not implemented');
    }
}
export function createServer(options: any, listener?: Function): Server {
    return new Server(options, listener);
}
export function connect(...args: any[]): TLSSocket {
    const parsed = netOptions(args);
    const options = parsed[0];
    return new TLSSocket(null, options).connect(...args);
}
export default {
    TLSSocket,
    Server,
    SecureContext,
    createSecureContext,
    createServer,
    connect,
    DEFAULT_MIN_VERSION,
    DEFAULT_MAX_VERSION,
};
