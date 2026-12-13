import { primordials } from 'tuki:core/primordials';
import { byteView } from 'tuki:encoding/bytes';
import { TextDecoder } from 'tuki:encoding/mod';
import { tlsConfig } from 'tuki:tls/ops';
const {
    TypeError,
    RangeError,
    ArrayIsArray,
    NumberIsInteger,
    TypedArrayByteLength,
    TypedArraySubarray,
    StringPrototypeCharCodeAt,
} = primordials;

export type Material = string | ArrayBuffer | ArrayBufferView;
export interface TLSOptions {
    key?: Material | Material[];
    cert?: Material | Material[];
    ca?: Material | Material[];
    serverName?: string;
    servername?: string;
    rejectUnauthorized?: boolean;
    requestCert?: boolean;
    minVersion?: 'TLSv1.2' | 'TLSv1.3';
    maxVersion?: 'TLSv1.2' | 'TLSv1.3';
    ALPNProtocols?: string[] | Uint8Array;
    handshakeTimeout?: number;
    // Null denotes the absence of a serialized TLS session.
    session?: null;
}
export interface PreparedTLS {
    handle: unknown;
    servername?: string;
    timeout: number;
}
function pem(value: Material | Material[] | undefined): string | undefined {
    if (value === undefined) return undefined;
    if (ArrayIsArray(value)) {
        let result = '';
        for (let i = 0; i < value.length; i++) result += pem(value[i]) + '\n';
        return result;
    }
    return typeof value === 'string' ? value : new TextDecoder().decode(byteView(value));
}
function alpn(value: TLSOptions['ALPNProtocols']): string[] {
    if (value === undefined) return [];
    if (ArrayIsArray(value)) {
        const result = [];
        for (let i = 0; i < value.length; i++) {
            if (typeof value[i] !== 'string') throw new TypeError('Invalid ALPN protocol');
            for (let j = 0; j < value[i].length; j++)
                if (StringPrototypeCharCodeAt(value[i], j) > 127)
                    throw new TypeError('Only ASCII ALPN protocols are supported');
            result[i] = value[i];
        }
        return result;
    }
    const bytes = byteView(value);
    const result = [];
    for (let i = 0; i < TypedArrayByteLength(bytes);) {
        const length = bytes[i++];
        if (!length || i + length > TypedArrayByteLength(bytes))
            throw new TypeError('Invalid ALPN wire format');
        for (let j = i; j < i + length; j++)
            if (bytes[j] > 127) throw new TypeError('Only ASCII ALPN protocols are supported');
        result[result.length] = new TextDecoder().decode(TypedArraySubarray(bytes, i, i + length));
        i += length;
    }
    return result;
}
export function prepare(value: TLSOptions | true, server: boolean, http = false): PreparedTLS {
    const opts = value === true ? {} : value;
    if (opts === null || typeof opts !== 'object' || ArrayIsArray(opts))
        throw new TypeError('Invalid TLS options');
    for (const key of [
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
        'crl',
        'pskCallback',
    ]) {
        if (opts[key] !== undefined) throw new TypeError('Unsupported TLS option: ' + key);
    }
    // Clients may explicitly pass null on a session cache miss. This is
    // equivalent to omitting the session; serialized sessions remain unsupported.
    if (opts.session !== undefined && opts.session !== null)
        throw new TypeError('Unsupported TLS option: session');
    // Node uses an empty servername to suppress an explicit SNI override (IP hosts).
    const name = (opts.serverName ?? opts.servername) || undefined;
    if (server && name !== undefined)
        throw new TypeError('Dynamic server SNI selection is not implemented');
    if (name !== undefined && (typeof name !== 'string' || !name))
        throw new TypeError('Invalid TLS server name');
    if (opts.rejectUnauthorized !== undefined && typeof opts.rejectUnauthorized !== 'boolean')
        throw new TypeError('Invalid rejectUnauthorized');
    if (opts.requestCert !== undefined && typeof opts.requestCert !== 'boolean')
        throw new TypeError('Invalid requestCert');
    const timeout = opts.handshakeTimeout ?? 10000;
    if (!NumberIsInteger(timeout) || timeout < 1 || timeout > 0x7fffffff)
        throw new RangeError('Invalid TLS handshake timeout');
    const protocols = alpn(opts.ALPNProtocols);
    if (http && (name !== undefined || protocols.length !== 0))
        throw new TypeError('HTTP TLS server name override and custom ALPN are not implemented');
    if (ArrayIsArray(opts.key) && opts.key.length !== 1)
        throw new TypeError('Only one TLS private key is supported');
    const key = pem(opts.key);
    const cert = pem(opts.cert);
    const ca = pem(opts.ca);
    return {
        handle: tlsConfig(
            {
                key,
                cert,
                ca,
                rejectUnauthorized: opts.rejectUnauthorized !== false,
                requestCert: opts.requestCert === true,
                minVersion: opts.minVersion ?? 'TLSv1.2',
                maxVersion: opts.maxVersion ?? 'TLSv1.3',
                alpn: http && server ? ['http/1.1'] : protocols,
            },
            server,
        ),
        servername: name,
        timeout,
    };
}
