import { EventEmitter } from 'node:events';
import { primordials } from 'tuki:core/primordials';
import { capture, inContext } from 'tuki:core/async_context';
import type { Context } from 'tuki:core/async_context';
import { codedError } from 'tuki:node/errors';
import {
    workerInfo,
    workerChannel,
    workerBroadcast,
    workerSend,
    workerWait,
    workerTake,
    workerRef,
    workerClose,
    workerTerminate,
} from 'tuki:workers/ops';
import { workerMarkUncloneable, workerSpawn, queueNextTick } from 'tuki:node/ops';
const {
    Error,
    TypeError,
    Symbol,
    WeakMap,
    WeakMapPrototypeSet,
    WeakMapPrototypeDelete,
    WeakMapPrototypeGet,
    Map,
    MapPrototypeHas,
    MapPrototypeSet,
    MapPrototypeGet,
    MapPrototypeDelete,
    ArrayIsArray,
    ReflectApply,
    PromiseResolve,
    PromisePrototypeThen,
} = primordials;
const Emitter = EventEmitter as any;
function unsupported(feature: string): Error {
    return codedError(
        Error,
        'ERR_NOT_IMPLEMENTED',
        'node:worker_threads: ' + feature + ' is not implemented',
    );
}
const info = workerInfo();
export const isMainThread = info.id === 0;
export const isInternalThread = false;
export const threadId = info.id;
export const threadName = info.name;
export const workerData = info.data;
export const resourceLimits = {};
export const SHARE_ENV = Symbol('nodejs.worker_threads.SHARE_ENV');
const token = Symbol('MessagePort');
const handles = new WeakMap<object, number>();
function validateTransfer(list?: unknown) {
    if (list !== undefined && (!ArrayIsArray(list) || list.length !== 0))
        throw unsupported('transfer lists');
}
export class MessagePort extends Emitter {
    #id: number;
    #closed = false;
    #started = false;
    #referenced: boolean;
    #context: Context;
    #onmessage: Function | null = null;
    onmessageerror: Function | null = null;
    constructor(key: symbol, id: number, referenced = false) {
        super();
        if (key !== token) throw new TypeError('Illegal constructor');
        this.#id = id;
        this.#referenced = referenced;
        this.#context = capture();
        WeakMapPrototypeSet(handles, this, id);
        workerRef(id, referenced);
        this.on('newListener', (name: string) => {
            if (name === 'message') {
                this.ref();
                this.start();
            }
        });
        this.on('removeListener', (name: string) => {
            if (name === 'message' && !this.listenerCount('message') && !this.#onmessage)
                this.unref();
        });
    }
    get onmessage() {
        return this.#onmessage;
    }
    set onmessage(listener: Function | null) {
        this.#onmessage = typeof listener === 'function' ? listener : null;
        if (this.#onmessage) {
            this.ref();
            this.start();
        } else if (!this.listenerCount('message')) this.unref();
    }
    postMessage(value: unknown, transferList?: unknown): void {
        if (this.#closed) return;
        validateTransfer(transferList);
        workerSend(this.#id, value);
    }
    start(): void {
        if (this.#closed || this.#started) return;
        this.#started = true;
        PromisePrototypeThen(this.#pump(), undefined, (error: unknown) => {
            if (!this.#closed)
                queueNextTick(() => {
                    throw error;
                });
        });
    }
    async #pump(): Promise<void> {
        while (!this.#closed && (await workerWait(this.#id))) {
            if (this.#closed) return;
            const packet = workerTake(this.#id);
            if (packet?.kind !== 'message') continue;
            // Listener changes to the current context belong to this delivery.
            // The next native message must enter the port's original context.
            inContext(this.#context, this.#dispatchMessage, this, [packet.value]);
        }
        if (!this.#closed) this.close();
    }
    #dispatchMessage(value: unknown): void {
        this.emit('message', value);
        if (this.#onmessage !== null) {
            ReflectApply(this.#onmessage, this, [{ type: 'message', data: value, target: this }]);
        }
    }
    close(): void {
        if (this.#closed) return;
        this.#closed = true;
        this.#referenced = false;
        WeakMapPrototypeDelete(handles, this);
        this.#context = undefined;
        workerClose(this.#id);
        queueNextTick(() => this.emit('close'));
    }
    ref(): this {
        if (!this.#closed) {
            this.#referenced = true;
            workerRef(this.#id, true);
        }
        return this;
    }
    unref(): this {
        this.#referenced = false;
        if (!this.#closed) workerRef(this.#id, false);
        return this;
    }
    hasRef(): boolean {
        return this.#referenced;
    }
    #listeners = new Map<Function, Function>();
    addEventListener(name: string, listener: Function): void {
        if (typeof listener !== 'function' || MapPrototypeHas(this.#listeners, listener)) return;
        const wrapped = (value: unknown) =>
            ReflectApply(listener, this, [{ type: name, data: value, target: this }]);
        MapPrototypeSet(this.#listeners, listener, wrapped);
        this.on(name, wrapped);
    }
    removeEventListener(name: string, listener: Function): void {
        const wrapped = MapPrototypeGet(this.#listeners, listener);
        if (wrapped) {
            MapPrototypeDelete(this.#listeners, listener);
            this.removeListener(name, wrapped);
        }
    }
}
export const parentPort = info.parent === undefined ? null : new MessagePort(token, info.parent);
export class MessageChannel {
    readonly port1: MessagePort;
    readonly port2: MessagePort;
    constructor() {
        const [a, b] = workerChannel();
        this.port1 = new MessagePort(token, a);
        this.port2 = new MessagePort(token, b);
    }
}
export class BroadcastChannel extends MessagePort {
    readonly name: string;
    constructor(name: string) {
        const text = String(name);
        super(token, workerBroadcast(text), true);
        this.name = text;
        this.start();
    }
}
export class Worker extends Emitter {
    #id: number;
    #threadId: number;
    #exited = false;
    #exitCode = 0;
    #context: Context;
    readonly threadName: string;
    readonly stdin = null;
    readonly stdout = null;
    readonly stderr = null;
    readonly resourceLimits = {};
    constructor(filename: unknown, options: any = {}) {
        super();
        this.#context = capture();
        const entry =
            typeof filename === 'string'
                ? filename
                : filename instanceof URL && filename.protocol === 'file:'
                  ? filename.href
                  : null;
        if (entry === null) throw new TypeError('Worker filename must be a string or file URL');
        if (options.transferList?.length) throw unsupported('transfer lists');
        if (
            options.env !== undefined ||
            options.execArgv !== undefined ||
            options.resourceLimits !== undefined ||
            options.stdin ||
            options.stdout ||
            options.stderr
        )
            throw unsupported('worker options');
        this.threadName = String(options.name ?? '');
        const [id, thread] = workerSpawn(
            entry,
            !!options.eval,
            this.threadName,
            options.workerData,
            options.argv ?? [],
        );
        this.#id = id;
        this.#threadId = thread;
        PromisePrototypeThen(this.#pump(), undefined, (error: unknown) => {
            if (!this.#exited)
                queueNextTick(() => {
                    throw error;
                });
        });
    }
    get threadId(): number {
        return this.#exited ? -1 : this.#threadId;
    }
    async #pump(): Promise<void> {
        while (!this.#exited && (await workerWait(this.#id))) {
            const packet = workerTake(this.#id);
            if (!packet) continue;
            inContext(this.#context, this.#dispatchPacket, this, [packet]);
        }
    }
    #dispatchPacket(packet: { kind: string; value?: any }): void {
        switch (packet.kind) {
            case 'online':
                this.emit('online');
                break;
            case 'message':
                this.emit('message', packet.value);
                break;
            case 'error':
                this.emit('error', new Error(packet.value));
                break;
            case 'exit':
                this.#exitCode = packet.value;
                this.#exited = true;
                workerClose(this.#id);
                this.emit('exit', packet.value);
                this.#context = undefined;
                return;
        }
    }
    postMessage(value: unknown, transferList?: unknown): void {
        if (this.#exited) return;
        validateTransfer(transferList);
        workerSend(this.#id, value);
    }
    ref(): this {
        if (!this.#exited) {
            workerRef(this.#id, true);
        }
        return this;
    }
    unref(): this {
        if (!this.#exited) workerRef(this.#id, false);
        return this;
    }
    terminate(): Promise<number> {
        if (this.#exited) return PromiseResolve(this.#exitCode);
        this.ref();
        const result = new Promise<number>((resolve) => this.once('exit', resolve));
        workerTerminate(this.#id);
        return result;
    }
    async getHeapSnapshot(_options?: unknown): Promise<never> {
        throw unsupported('Worker heap snapshots');
    }
    async getHeapStatistics(): Promise<never> {
        throw unsupported('Worker heap statistics');
    }
    async cpuUsage(_previous?: unknown): Promise<never> {
        throw unsupported('Worker CPU usage');
    }
    async startCpuProfile(): Promise<never> {
        throw unsupported('Worker CPU profiling');
    }
    async startHeapProfile(_options?: unknown): Promise<never> {
        throw unsupported('Worker heap profiling');
    }
    readonly performance = { eventLoopUtilization: () => ({ idle: 0, active: 0, utilization: 0 }) };
}

export function markAsUncloneable(object: unknown): void {
    // Like Node, primitives are ignored.
    if ((typeof object !== 'object' && typeof object !== 'function') || object === null) return;

    workerMarkUncloneable(object);
}
export function markAsUntransferable(_object: unknown): void {
    throw unsupported('markAsUntransferable');
}
export function isMarkedAsUntransferable(_object: unknown): boolean {
    return false;
}
export function moveMessagePortToContext(_port: MessagePort, _context: unknown): MessagePort {
    throw unsupported('moveMessagePortToContext');
}
export function receiveMessageOnPort(
    port: MessagePort | BroadcastChannel,
): { message: unknown } | undefined {
    const id = WeakMapPrototypeGet(handles, port);
    if (id === undefined) return undefined;
    const packet = workerTake(id);
    if (packet?.kind === 'message') return { message: packet.value };
}
export async function postMessageToThread(
    _id: number,
    _value: unknown,
    _transferList?: unknown,
    _timeout?: number,
): Promise<never> {
    throw unsupported('Cross-thread messaging');
}
export function setEnvironmentData(_key: unknown, _value?: unknown): void {}
export function getEnvironmentData(_key: unknown): undefined {
    return undefined;
}
import { locks } from 'tuki:workers/locks';
export { locks };
export default {
    isMainThread,
    isInternalThread,
    threadId,
    threadName,
    parentPort,
    workerData,
    resourceLimits,
    SHARE_ENV,
    MessagePort,
    MessageChannel,
    BroadcastChannel,
    Worker,
    markAsUncloneable,
    markAsUntransferable,
    isMarkedAsUntransferable,
    moveMessagePortToContext,
    receiveMessageOnPort,
    postMessageToThread,
    setEnvironmentData,
    getEnvironmentData,
    locks,
};
