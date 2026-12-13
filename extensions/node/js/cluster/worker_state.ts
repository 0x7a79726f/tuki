import { primordials } from 'tuki:core/primordials';
import { EventEmitter } from 'node:events';
import process from 'tuki:node/process-core';
import { codedError } from 'tuki:node/errors';

const {
    Error,
    Number,
    ReflectApply,
    Set,
    SetPrototypeAdd,
    SetPrototypeDelete,
    SetPrototypeValues,
    SetIteratorPrototypeNext,
    ArrayPrototypePush,
} = primordials;
const Emitter = EventEmitter as any;
const command = 'NODE_TUKI_CLUSTER';
const servers = new Set<any>();
let currentWorker: Worker | undefined;

export function sendControl(target: any, act: string, data?: unknown, callback?: Function): void {
    if (target.connected) {
        target.send({ cmd: command, act, data }, undefined, undefined, callback);
    }
}

export function isControl(message: any): boolean {
    return message !== null && typeof message === 'object' && message.cmd === command;
}

export class Worker extends Emitter {
    id: number;
    process: any;
    state: string;
    exitedAfterDisconnect: boolean | undefined;

    constructor(options: { id?: number; process?: any; state?: string } = {}) {
        super();
        this.id = (options?.id ?? 0) | 0;
        this.state = options?.state ?? 'none';
        this.process = options?.process;
        if (this.process !== undefined) {
            this.process.on('message', (message, handle) => this.emit('message', message, handle));
            this.process.on('error', (error) => this.emit('error', error));
        }
    }

    isConnected(): boolean {
        return this.process.connected;
    }

    isDead(): boolean {
        return this.process.exitCode != null || this.process.signalCode != null || this.state === 'dead';
    }

    send(...args: any[]): boolean {
        return ReflectApply(this.process.send, this.process, args);
    }

    disconnect(): this {
        if (!this.isConnected() || this.exitedAfterDisconnect) return this;
        if (this === currentWorker) {
            disconnectWorker();
        } else {
            this.exitedAfterDisconnect = true;
            sendControl(this.process, 'disconnect');
        }
        return this;
    }

    destroy(signal: string | number = 'SIGTERM'): void {
        if (this === currentWorker) {
            if (this.state === 'destroying') return;
            this.state = 'destroying';
            this.exitedAfterDisconnect = true;
            if (!this.isConnected()) process.exit(0);
            process.once('disconnect', () => process.exit(0));
            sendControl(process, 'exitedAfterDisconnect');
            process.disconnect!();
        } else {
            this.process.kill(signal);
        }
    }

    kill(signal?: string | number): void {
        this.destroy(signal);
    }
}

export function getWorker(): Worker | undefined {
    return currentWorker;
}

export function initializeClusterWorker(): void {
    const id = process.env.NODE_UNIQUE_ID;
    if (id === undefined || currentWorker !== undefined) return;
    delete process.env.NODE_UNIQUE_ID;
    const worker = new Worker({ id: Number(id), process, state: 'online' });
    currentWorker = worker;

    process.on('internalMessage', (message) => {
        if (isControl(message) && message.act === 'disconnect') disconnectWorker();
    });
    process.once('disconnect', () => {
        worker.state = 'disconnected';
        worker.emit('disconnect');
        if (!worker.exitedAfterDisconnect) process.exit(0);
    });
    sendControl(process, 'online');
}

function disconnectWorker(): void {
    const worker = currentWorker;
    if (!worker || worker.exitedAfterDisconnect || !worker.isConnected()) return;
    worker.exitedAfterDisconnect = true;
    worker.state = 'disconnecting';
    const closing: any[] = [];
    const iterator = SetPrototypeValues(servers);
    for (let entry = SetIteratorPrototypeNext(iterator); !entry.done; entry = SetIteratorPrototypeNext(iterator)) {
        ArrayPrototypePush(closing, entry.value);
    }
    let pending = closing.length + 1;
    const done = () => {
        if (--pending !== 0 || !worker.isConnected()) return;
        sendControl(process, 'exitedAfterDisconnect');
        process.disconnect!();
    };
    for (let i = 0; i < closing.length; i++) closing[i].close(done);
    done();
}

// Explicitly reject the shared-listener mode until the transport supports passing
// native handles. Independent exclusive servers can still be used in workers.
export function registerClusterServer(server: any, exclusive: boolean): void {
    if (!currentWorker) return;
    if (currentWorker.exitedAfterDisconnect) {
        throw codedError(Error, 'ERR_IPC_DISCONNECTED', 'Cluster worker is disconnecting');
    }
    if (!exclusive) {
        throw codedError(Error, 'ERR_NOT_IMPLEMENTED', 'Cluster shared server handles are not implemented; use exclusive: true');
    }
    SetPrototypeAdd(servers, server);
}

export function unregisterClusterServer(server: any): void {
    if (currentWorker) SetPrototypeDelete(servers, server);
}
