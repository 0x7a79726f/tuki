// WebSocket client and shared message conversions for tuki:http.
import { primordials } from 'tuki:core/primordials';
import { lazyModule } from 'tuki:core/lazy';
import { Event, EventTarget, MessageEvent } from 'tuki:events/interfaces';
import { defineInterface, requiredArguments } from 'tuki:webidl/interfaces';
import { urlGet, urlParse, urlSet } from 'tuki:url/ops';
import { utf8ByteLength } from 'tuki:encoding/ops';
import type { Blob } from 'tuki:blob/private';
import { createBlobFromBytes, isBlob, readBlobBytes } from 'tuki:blob/private';
import {
    fetchMarkUncloneable,
    websocketAbort,
    websocketBuffered,
    websocketClose,
    websocketConnect,
    websocketSend,
} from 'tuki:fetch/ops';
import type { WebSocketEvent } from 'tuki:fetch/ops';

const {
    ArrayPrototypeIncludes,
    DOMException,
    ObjectDefineProperty,
    StringPrototypeCharCodeAt,
    SymbolIterator,
    TypedArrayBuffer,
    TypedArrayByteLength,
} = primordials;

const loadEvents = lazyModule<typeof import('tuki:events/algorithms')>('tuki:events/algorithms');
const loadConversions =
    lazyModule<typeof import('tuki:webidl/conversions')>('tuki:webidl/conversions');

const CONNECTING = 0;
const OPEN = 1;
const CLOSING = 2;
const CLOSED = 3;

function syntaxError(message: string): DOMException {
    return new DOMException(message, 'SyntaxError');
}

function validProtocol(protocol: string): boolean {
    if (protocol.length === 0) return false;
    for (let i = 0; i < protocol.length; i++) {
        const code = StringPrototypeCharCodeAt(protocol, i);
        // RFC 9110 token characters.
        if (
            (code >= 48 && code <= 57) ||
            (code >= 65 && code <= 90) ||
            (code >= 97 && code <= 122) ||
            code === 33 ||
            code === 35 ||
            code === 36 ||
            code === 37 ||
            code === 38 ||
            code === 39 ||
            code === 42 ||
            code === 43 ||
            code === 45 ||
            code === 46 ||
            code === 94 ||
            code === 95 ||
            code === 96 ||
            code === 124 ||
            code === 126
        )
            continue;
        return false;
    }
    return true;
}

function normalizeURL(value: string): [string, string] {
    const parsed = urlParse(value);
    if (parsed === null) throw syntaxError('Invalid WebSocket URL');
    const scheme = urlGet(parsed, 'protocol');
    if (scheme === 'http:') urlSet(parsed, 'protocol', 'ws:');
    else if (scheme === 'https:') urlSet(parsed, 'protocol', 'wss:');
    else if (scheme !== 'ws:' && scheme !== 'wss:')
        throw syntaxError('Invalid WebSocket URL scheme');
    // The href check includes an empty fragment (#), which the hash getter omits.
    const href = urlGet(parsed, 'href');
    for (let i = 0; i < href.length; i++) {
        if (StringPrototypeCharCodeAt(href, i) === 35)
            throw syntaxError('WebSocket URL has a fragment');
    }
    if (urlGet(parsed, 'username') !== '' || urlGet(parsed, 'password') !== '') {
        throw syntaxError('WebSocket URL cannot contain credentials');
    }
    return [href, urlGet(parsed, 'origin')];
}

export function messageData(value: unknown): string | Uint8Array {
    const convert = loadConversions();
    if (isBlob(value)) return readBlobBytes(value);
    if (convert.isBufferSource(value)) {
        return convert.bufferSourceView(convert.toBufferSource(value, 'WebSocket message'));
    }
    return convert.toUSVString(value, 'WebSocket message');
}

export type BinaryType = 'uint8array' | 'arraybuffer' | 'blob';
export type BinaryMessage = Uint8Array | ArrayBuffer | Blob;

export function binaryMessage(data: Uint8Array, type: BinaryType): BinaryMessage {
    if (type === 'arraybuffer') return TypedArrayBuffer(data);
    if (type === 'blob') return createBlobFromBytes(data, '');
    return data;
}

export function messageSize(data: string | Uint8Array): number {
    return typeof data === 'string' ? utf8ByteLength(data) : TypedArrayByteLength(data);
}

export function closeReason(value: unknown): string {
    const reason = loadConversions().toUSVString(value, 'WebSocket close reason');
    if (messageSize(reason) > 123) throw syntaxError('WebSocket close reason exceeds 123 bytes');
    return reason;
}

export class CloseEvent extends Event {
    #code: number;
    #reason: string;
    #wasClean: boolean;

    constructor(type: unknown, init: any = undefined) {
        requiredArguments(arguments.length, 1, "Failed to construct 'CloseEvent'");
        const convert = loadConversions();
        super(type, init);
        const code = init?.code;
        this.#code = code === undefined ? 0 : convert.toUnsignedShort(code, 'CloseEvent code');
        const reason = init?.reason;
        this.#reason = reason === undefined ? '' : convert.toUSVString(reason, 'CloseEvent reason');
        this.#wasClean = convert.toBoolean(init?.wasClean);
    }

    get code() {
        return this.#code;
    }
    get reason() {
        return this.#reason;
    }
    get wasClean() {
        return this.#wasClean;
    }
}

export class WebSocket extends EventTarget {
    declare static readonly CONNECTING: 0;
    declare static readonly OPEN: 1;
    declare static readonly CLOSING: 2;
    declare static readonly CLOSED: 3;
    declare readonly CONNECTING: 0;
    declare readonly OPEN: 1;
    declare readonly CLOSING: 2;
    declare readonly CLOSED: 3;

    #url: string;
    #origin: string;
    #protocol = '';
    #extensions = '';
    #readyState = CONNECTING;
    #binaryType: 'blob' | 'arraybuffer' = 'blob';
    #socket: unknown;
    #discarded = 0;

    constructor(url: unknown, protocols: unknown = undefined) {
        super();
        requiredArguments(arguments.length, 1, "Failed to construct 'WebSocket'");
        const convert = loadConversions();
        const normalized = normalizeURL(convert.toUSVString(url, 'WebSocket URL'));
        this.#url = normalized[0];
        this.#origin = normalized[1];

        let list: string[];
        if (protocols === undefined) {
            list = [];
        } else if (
            protocols !== null &&
            (typeof protocols === 'object' || typeof protocols === 'function') &&
            (protocols as any)[SymbolIterator] !== undefined
        ) {
            list = convert.toSequence(protocols, convert.toDOMString, 'WebSocket protocols');
        } else {
            list = [convert.toDOMString(protocols, 'WebSocket protocols')];
        }
        const seen: string[] = [];
        for (let i = 0; i < list.length; i++) {
            if (!validProtocol(list[i]) || ArrayPrototypeIncludes(seen, list[i])) {
                throw syntaxError('Invalid or duplicate WebSocket protocol');
            }
            seen[seen.length] = list[i];
        }
        fetchMarkUncloneable(this);
        this.#socket = websocketConnect(this.#url, list, (event) => this.#dispatch(event));
    }

    get url() {
        return this.#url;
    }
    get readyState() {
        return this.#readyState;
    }
    get protocol() {
        return this.#protocol;
    }
    get extensions() {
        return this.#extensions;
    }
    get bufferedAmount() {
        return websocketBuffered(this.#socket) + this.#discarded;
    }
    get binaryType() {
        return this.#binaryType;
    }
    set binaryType(value: unknown) {
        const converted = loadConversions().toDOMString(value, 'WebSocket binaryType');
        if (converted === 'blob' || converted === 'arraybuffer') this.#binaryType = converted;
    }

    get onopen() {
        return loadEvents().getEventHandler(this, 'open');
    }
    set onopen(value: unknown) {
        loadEvents().setEventHandler(this, 'open', value);
    }
    get onmessage() {
        return loadEvents().getEventHandler(this, 'message');
    }
    set onmessage(value: unknown) {
        loadEvents().setEventHandler(this, 'message', value);
    }
    get onerror() {
        return loadEvents().getEventHandler(this, 'error');
    }
    set onerror(value: unknown) {
        loadEvents().setEventHandler(this, 'error', value);
    }
    get onclose() {
        return loadEvents().getEventHandler(this, 'close');
    }
    set onclose(value: unknown) {
        loadEvents().setEventHandler(this, 'close', value);
    }

    send(value: unknown): void {
        requiredArguments(arguments.length, 1, "Failed to execute 'send' on 'WebSocket'");
        const data = messageData(value);
        if (this.#readyState === CONNECTING) {
            throw new DOMException('WebSocket is connecting', 'InvalidStateError');
        }
        if (this.#readyState !== OPEN) {
            this.#discarded += messageSize(data);
            return;
        }
        if (websocketSend(this.#socket, data) < 0) {
            this.#discarded += messageSize(data);
            this.#readyState = CLOSING;
            websocketAbort(this.#socket);
        }
    }

    close(code?: unknown, reason?: unknown): void {
        const convert = loadConversions();
        const number =
            code === undefined ? 0 : convert.toUnsignedShort(code, 'WebSocket close code');
        const message =
            reason === undefined ? '' : convert.toUSVString(reason, 'WebSocket close reason');
        if (code !== undefined && number !== 1000 && (number < 3000 || number > 4999)) {
            throw new DOMException('Invalid WebSocket close code', 'InvalidAccessError');
        }
        if (messageSize(message) > 123)
            throw syntaxError('WebSocket close reason exceeds 123 bytes');
        if (this.#readyState === CLOSING || this.#readyState === CLOSED) return;
        if (this.#readyState === CONNECTING) {
            this.#readyState = CLOSING;
            websocketAbort(this.#socket);
            return;
        }
        this.#readyState = CLOSING;
        websocketClose(this.#socket, number === 0 && message !== '' ? 1000 : number, message);
    }

    #dispatch(event: WebSocketEvent): void {
        const events = loadEvents();
        if (event[0] === 'open') {
            if (this.#readyState !== CONNECTING) return;
            this.#readyState = OPEN;
            this.#protocol = event[1];
            events.fireEvent(this, 'open');
        } else if (event[0] === 'message') {
            if (this.#readyState !== OPEN) return;
            const data = event[1];
            events.fireTrustedEvent(
                this,
                new MessageEvent('message', {
                    data:
                        typeof data === 'string'
                            ? data
                            : this.#binaryType === 'arraybuffer'
                              ? TypedArrayBuffer(data)
                              : createBlobFromBytes(data, ''),
                    origin: this.#origin,
                }),
            );
        } else if (event[0] === 'close') {
            this.#readyState = CLOSED;
            if (!event[3]) events.fireEvent(this, 'error');
            events.fireTrustedEvent(
                this,
                new CloseEvent('close', {
                    code: event[1],
                    reason: event[2],
                    wasClean: event[3],
                }),
            );
        }
    }
}

defineInterface(CloseEvent.prototype, 'CloseEvent', ['code', 'reason', 'wasClean']);
defineInterface(WebSocket.prototype, 'WebSocket', [
    'url',
    'readyState',
    'protocol',
    'extensions',
    'bufferedAmount',
    'binaryType',
    'onopen',
    'onmessage',
    'onerror',
    'onclose',
    'send',
    'close',
]);
const states = ['CONNECTING', 'OPEN', 'CLOSING', 'CLOSED'];
for (let i = 0; i < states.length; i++) {
    ObjectDefineProperty(WebSocket, states[i], { value: i, enumerable: true });
    ObjectDefineProperty(WebSocket.prototype, states[i], { value: i, enumerable: true });
}
