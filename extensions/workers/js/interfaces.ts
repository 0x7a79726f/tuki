import { primordials } from 'tuki:core/primordials';
import { capture, inContext } from 'tuki:core/async_context';
import type { Context } from 'tuki:core/async_context';
import { Event, EventTarget, registerGlobalEventTarget } from 'tuki:events/interfaces';
import {
    fireTrustedEvent,
    getEventHandler,
    setEventHandler,
    reportException,
} from 'tuki:events/algorithms';
import { defineInterface, requiredArguments } from 'tuki:webidl/interfaces';
import {
    workerChannel,
    workerBroadcast,
    workerSend,
    workerWait,
    workerTake,
    workerRef,
    workerClose,
    workerTerminate,
    workerSpawnWeb,
    workerScopeClose,
} from 'tuki:workers/ops';
import { defineGlobal } from 'tuki:core/bootstrap';
import { queueMicrotask } from 'tuki:core/microtasks';

const {
    ArrayIsArray,
    ArrayPrototypeSlice,
    ObjectFreeze,
    ObjectDefineProperty,
    PromisePrototypeThen,
    ReflectApply,
    TypeError,
    DOMException,
    String,
} = primordials;
const { addEventListener, removeEventListener, dispatchEvent } = EventTarget.prototype;

export class MessageEvent extends Event {
    #data: unknown;
    #origin: string;
    #lastEventId: string;
    #source: unknown;
    #ports: readonly MessagePort[];
    constructor(type: unknown, init: any = undefined) {
        requiredArguments(arguments.length, 1, "Failed to construct 'MessageEvent'");
        super(type, init);
        this.#data = init?.data === undefined ? null : init.data;
        this.#origin = String(init?.origin ?? '');
        this.#lastEventId = String(init?.lastEventId ?? '');
        this.#source = init?.source ?? null;
        this.#ports = ObjectFreeze(
            init?.ports === undefined ? [] : ArrayPrototypeSlice(init.ports),
        );
    }
    get data() {
        return this.#data;
    }
    get origin() {
        return this.#origin;
    }
    get lastEventId() {
        return this.#lastEventId;
    }
    get source() {
        return this.#source;
    }
    get ports() {
        return this.#ports;
    }
}
export class ErrorEvent extends Event {
    #message: string;
    #filename: string;
    #lineno: number;
    #colno: number;
    #error: unknown;
    constructor(type: unknown, init: any = undefined) {
        requiredArguments(arguments.length, 1, "Failed to construct 'ErrorEvent'");
        super(type, init);
        this.#message = String(init?.message ?? '');
        this.#filename = String(init?.filename ?? '');
        this.#lineno = Number(init?.lineno ?? 0) >>> 0;
        this.#colno = Number(init?.colno ?? 0) >>> 0;
        this.#error = init?.error ?? null;
    }
    get message() {
        return this.#message;
    }
    get filename() {
        return this.#filename;
    }
    get lineno() {
        return this.#lineno;
    }
    get colno() {
        return this.#colno;
    }
    get error() {
        return this.#error;
    }
}
function validateTransfer(options: any) {
    const list = ArrayIsArray(options) ? options : options?.transfer;
    if (list !== undefined && (!ArrayIsArray(list) || list.length !== 0))
        throw new DOMException('Transfer lists are not implemented', 'DataCloneError');
}
type Packet = { kind: string; value?: any };
class Receiver {
    #id: number;
    #receive: (packet: Packet) => void;
    #started = false;
    #closed = false;
    #referenced = false;
    #context: Context;
    constructor(id: number, receive: (packet: Packet) => void) {
        this.#id = id;
        this.#receive = receive;
        this.#context = capture();
    }
    get closed() {
        return this.#closed;
    }
    start() {
        if (this.#closed || this.#started) return;
        this.#started = true;
        this.ref(true);
        PromisePrototypeThen(this.#pump(), undefined, reportException);
    }
    async #pump() {
        while (!this.#closed && (await workerWait(this.#id))) {
            if (this.#closed) return;
            let packet;
            try {
                packet = workerTake(this.#id);
            } catch (error) {
                inContext(this.#context, this.#receive, undefined, [
                    { kind: 'messageerror', value: error },
                ]);
                continue;
            }
            if (packet) inContext(this.#context, this.#receive, undefined, [packet]);
        }
        if (!this.#closed) this.close();
    }
    get referenced() {
        return this.#referenced && !this.#closed;
    }
    ref(referenced: boolean) {
        if (this.#closed) return;
        this.#referenced = referenced;
        workerRef(this.#id, referenced);
    }
    send(value: unknown, options?: unknown) {
        if (this.#closed) return;
        validateTransfer(options);
        workerSend(this.#id, value);
    }
    terminate() {
        if (!this.#closed) workerTerminate(this.#id);
    }
    close() {
        if (this.#closed) return;
        this.#closed = true;
        this.#context = undefined;
        workerClose(this.#id);
    }
}
function dispatchMessage(target: EventTarget, packet: Packet) {
    if (packet.kind === 'message' || packet.kind === 'messageerror')
        fireTrustedEvent(target, new MessageEvent(packet.kind, { data: packet.value }));
}
const portToken = ObjectFreeze({});
export class MessagePort extends EventTarget {
    #receiver: Receiver;
    constructor(token?: object, id?: number) {
        super();
        if (token !== portToken || id === undefined) throw new TypeError('Illegal constructor');
        workerRef(id, false);
        this.#receiver = new Receiver(id, (packet) => dispatchMessage(this, packet));
    }
    postMessage(message: unknown, options?: unknown) {
        requiredArguments(arguments.length, 1, "Failed to execute 'postMessage' on 'MessagePort'");
        this.#receiver.send(message, options);
    }
    start() {
        this.#receiver.start();
    }
    close() {
        this.#receiver.close();
    }
    // Node's MessagePort methods. Like a libuv handle, a referenced port keeps the
    // event loop alive, even without listeners.
    ref() {
        this.#receiver.ref(true);
    }
    unref() {
        this.#receiver.ref(false);
    }
    hasRef() {
        return this.#receiver.referenced;
    }
    get onmessage() {
        return getEventHandler(this, 'message');
    }
    set onmessage(value: unknown) {
        setEventHandler(this, 'message', value);
        this.#receiver.start();
    }
    get onmessageerror() {
        return getEventHandler(this, 'messageerror');
    }
    set onmessageerror(value: unknown) {
        setEventHandler(this, 'messageerror', value);
    }
}
export class MessageChannel {
    #port1: MessagePort;
    #port2: MessagePort;
    constructor() {
        const [a, b] = workerChannel();
        this.#port1 = new MessagePort(portToken, a);
        this.#port2 = new MessagePort(portToken, b);
    }
    get port1() {
        return this.#port1;
    }
    get port2() {
        return this.#port2;
    }
}
export class BroadcastChannel extends EventTarget {
    #name: string;
    #receiver: Receiver;
    constructor(name: unknown) {
        super();
        requiredArguments(arguments.length, 1, "Failed to construct 'BroadcastChannel'");
        this.#name = String(name);
        this.#receiver = new Receiver(workerBroadcast(this.#name), (packet) =>
            dispatchMessage(this, packet),
        );
        this.#receiver.start();
    }
    get name() {
        return this.#name;
    }
    postMessage(message: unknown) {
        requiredArguments(
            arguments.length,
            1,
            "Failed to execute 'postMessage' on 'BroadcastChannel'",
        );
        if (this.#receiver.closed)
            throw new DOMException('BroadcastChannel is closed', 'InvalidStateError');
        this.#receiver.send(message);
    }
    close() {
        this.#receiver.close();
    }
    get onmessage() {
        return getEventHandler(this, 'message');
    }
    set onmessage(value: unknown) {
        setEventHandler(this, 'message', value);
    }
    get onmessageerror() {
        return getEventHandler(this, 'messageerror');
    }
    set onmessageerror(value: unknown) {
        setEventHandler(this, 'messageerror', value);
    }
}
export class Worker extends EventTarget {
    #receiver: Receiver;
    #terminated = false;
    constructor(scriptURL: unknown, options: any = undefined) {
        super();
        requiredArguments(arguments.length, 1, "Failed to construct 'Worker'");
        const entry = String(scriptURL);
        const type = String(options?.type ?? 'classic');
        if (type !== 'module' && type !== 'classic') throw new TypeError('Invalid Worker type');
        // Local file paths and file URLs only; Tuki has no remote script loader.
        if (
            /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(entry) &&
            !/^file:/i.test(entry) &&
            !/^[a-zA-Z]:[\\/]/.test(entry)
        )
            throw new DOMException('Only local worker scripts are supported', 'NotSupportedError');
        const [id] = workerSpawnWeb(entry, String(options?.name ?? ''), type === 'classic');
        this.#receiver = new Receiver(id, (packet) => {
            if (packet.kind === 'exit') {
                this.#receiver.close();
                return;
            }
            if (this.#terminated) return;
            if (packet.kind === 'error') {
                fireTrustedEvent(
                    this,
                    new ErrorEvent('error', { message: packet.value, cancelable: true }),
                );
            } else dispatchMessage(this, packet);
        });
        this.#receiver.start();
    }
    postMessage(message: unknown, options?: unknown) {
        requiredArguments(arguments.length, 1, "Failed to execute 'postMessage' on 'Worker'");
        if (!this.#terminated) this.#receiver.send(message, options);
    }
    terminate(): void {
        if (this.#terminated) return;
        this.#terminated = true;
        this.#receiver.terminate();
    }
    get onmessage() {
        return getEventHandler(this, 'message');
    }
    set onmessage(value: unknown) {
        setEventHandler(this, 'message', value);
    }
    get onmessageerror() {
        return getEventHandler(this, 'messageerror');
    }
    set onmessageerror(value: unknown) {
        setEventHandler(this, 'messageerror', value);
    }
    get onerror() {
        return getEventHandler(this, 'error');
    }
    set onerror(value: unknown) {
        setEventHandler(this, 'error', value);
    }
}
defineInterface(MessageEvent.prototype, 'MessageEvent', [
    'data',
    'origin',
    'lastEventId',
    'source',
    'ports',
]);
defineInterface(ErrorEvent.prototype, 'ErrorEvent', [
    'message',
    'filename',
    'lineno',
    'colno',
    'error',
]);
defineInterface(MessagePort.prototype, 'MessagePort', [
    'postMessage',
    'start',
    'close',
    'onmessage',
    'onmessageerror',
]);
defineInterface(MessageChannel.prototype, 'MessageChannel', ['port1', 'port2']);
defineInterface(BroadcastChannel.prototype, 'BroadcastChannel', [
    'name',
    'postMessage',
    'close',
    'onmessage',
    'onmessageerror',
]);
defineInterface(Worker.prototype, 'Worker', [
    'postMessage',
    'terminate',
    'onmessage',
    'onmessageerror',
    'onerror',
]);

export function installWorkerGlobal(id: number) {
    const target = globalThis as unknown as EventTarget;
    registerGlobalEventTarget(target);
    const receiver = new Receiver(id, (packet) => dispatchMessage(target, packet));
    let closing = false;
    defineGlobal('self', globalThis);
    defineGlobal('postMessage', function postMessage(message: unknown, options?: unknown) {
        requiredArguments(arguments.length, 1, "Failed to execute 'postMessage'");
        if (!closing) receiver.send(message, options);
    });
    defineGlobal('close', function close() {
        if (closing) return;
        closing = true;
        queueMicrotask(() => workerScopeClose());
    });
    defineGlobal('addEventListener', (...args: any[]) =>
        ReflectApply(addEventListener, target, args),
    );
    defineGlobal('removeEventListener', (...args: any[]) =>
        ReflectApply(removeEventListener, target, args),
    );
    defineGlobal('dispatchEvent', (event: Event) => ReflectApply(dispatchEvent, target, [event]));
    for (const type of ['message', 'messageerror', 'error']) {
        ObjectDefineProperty(globalThis, 'on' + type, {
            configurable: true,
            enumerable: true,
            get: () => getEventHandler(target, type),
            set: (value: unknown) => setEventHandler(target, type, value),
        });
    }
    receiver.start();
}
