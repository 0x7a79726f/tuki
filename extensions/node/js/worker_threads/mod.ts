import { EventEmitter } from 'node:events';
import { primordials } from 'tuki:core/primordials';
import { codedError } from 'tuki:node/errors';
const { Error, Symbol, PromiseResolve } = primordials;
const Emitter = EventEmitter as any;
function unsupported(feature: string): Error {
    return codedError(
        Error,
        'ERR_NOT_IMPLEMENTED',
        'node:worker_threads: ' + feature + ' is not implemented',
    );
}
export const isMainThread = true;
export const isInternalThread = false;
export const threadId = 0;
export const threadName = '';
export const parentPort = null;
export const workerData = null;
export const resourceLimits = {};
export const SHARE_ENV = Symbol('nodejs.worker_threads.SHARE_ENV');

export class MessagePort extends Emitter {
    onmessage: Function | null = null;
    onmessageerror: Function | null = null;
    postMessage(_value: unknown, _transferList?: unknown): void {}
    start(): void {}
    close(): void {}
    ref(): this {
        return this;
    }
    unref(): this {
        return this;
    }
    hasRef(): boolean {
        return false;
    }
    addEventListener(name: string, listener: Function): void {
        this.on(name, listener);
    }
    removeEventListener(name: string, listener: Function): void {
        this.removeListener(name, listener);
    }
}
export class MessageChannel {
    readonly port1 = new MessagePort();
    readonly port2 = new MessagePort();
}
export class BroadcastChannel extends MessagePort {
    constructor(readonly name: string) {
        super();
    }
}
export class Worker extends Emitter {
    readonly threadId = -1;
    readonly threadName = '';
    readonly stdin = null;
    readonly stdout = null;
    readonly stderr = null;
    readonly resourceLimits = {};
    constructor(_filename: unknown, _options?: unknown) {
        super();
    }
    postMessage(_value: unknown, _transferList?: unknown): void {}
    ref(): this {
        return this;
    }
    unref(): this {
        return this;
    }
    terminate(): Promise<number> {
        return PromiseResolve(0);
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
export function markAsUncloneable(_object: unknown): void {}
export function markAsUntransferable(_object: unknown): void {}
export function isMarkedAsUntransferable(_object: unknown): boolean {
    return false;
}
export function moveMessagePortToContext(port: MessagePort, _context: unknown): MessagePort {
    return port;
}
export function receiveMessageOnPort(_port: MessagePort | BroadcastChannel): undefined {
    return undefined;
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
export const locks = {
    async request(_name: string, ..._args: any[]): Promise<never> {
        throw unsupported('Worker locks');
    },
    async query(): Promise<{ held: unknown[]; pending: unknown[] }> {
        return { held: [], pending: [] };
    },
};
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
