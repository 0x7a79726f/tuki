import { primordials } from 'tuki:core/primordials';
import { Worker, sendControl } from 'tuki:node-stream/cluster-worker';

const {
    Map,
    MapPrototypeGet,
    MapPrototypeSet,
    MapPrototypeDelete,
    MapPrototypeEntries,
    MapPrototypeGetSize,
    MapIteratorPrototypeNext,
} = primordials;
type Member = { worker: Worker; id: number };
type Endpoint = {
    leader: Member;
    members: Map<number, Member>;
    host: string;
    port: number;
    bound: boolean;
};
const endpoints = new Map<string, Endpoint>();

function reply(member: Member, data: object): void {
    sendControl(member.worker.process, 'endpoint', { id: member.id, ...data });
}

function eachMember(endpoint: Endpoint, fn: (member: Member) => void): void {
    const entries = MapPrototypeEntries(endpoint.members);
    for (
        let entry = MapIteratorPrototypeNext(entries);
        !entry.done;
        entry = MapIteratorPrototypeNext(entries)
    ) {
        fn(entry.value[1]);
    }
}

function release(
    key: string,
    endpoint: Endpoint,
    worker: Worker,
    error?: string,
    code?: string,
): void {
    const member = MapPrototypeGet(endpoint.members, worker.id);
    if (!member) return;
    MapPrototypeDelete(endpoint.members, worker.id);
    if (!endpoint.bound && endpoint.leader === member) {
        eachMember(endpoint, (waiting) =>
            reply(waiting, {
                error: error ?? 'Cluster listener closed before binding',
                code: code ?? 'ERR_CLUSTER_BIND',
            }),
        );
        MapPrototypeDelete(endpoints, key);
    } else if (!MapPrototypeGetSize(endpoint.members)) {
        MapPrototypeDelete(endpoints, key);
    }
}

export function handleServerMessage(worker: Worker, message: any): void {
    const data = message.data;
    if (!data || typeof data.key !== 'string') return;
    const key = data.key;
    let endpoint = MapPrototypeGet(endpoints, key);
    if (message.act === 'queryServer') {
        if (worker.exitedAfterDisconnect) {
            reply(
                { worker, id: data.id },
                { error: 'Cluster worker is disconnecting', code: 'ERR_IPC_DISCONNECTED' },
            );
            return;
        }
        const member = { worker, id: data.id };
        if (!endpoint) {
            endpoint = {
                leader: member,
                members: new Map(),
                host: data.host,
                port: data.port,
                bound: false,
            };
            MapPrototypeSet(endpoints, key, endpoint);
            MapPrototypeSet(endpoint.members, worker.id, member);
            reply(member, { host: data.host, port: data.port, leader: true });
        } else if (MapPrototypeGet(endpoint.members, worker.id)) {
            reply(member, { error: 'Address already in use', code: 'EADDRINUSE' });
        } else {
            MapPrototypeSet(endpoint.members, worker.id, member);
            if (endpoint.bound)
                reply(member, { host: endpoint.host, port: endpoint.port, leader: false });
        }
    } else if (endpoint) {
        const member = MapPrototypeGet(endpoint.members, worker.id);
        if (!member || member.id !== data.id) return;
        if (message.act === 'bound' && !endpoint.bound && endpoint.leader === member) {
            endpoint.bound = true;
            endpoint.host = data.host;
            endpoint.port = data.port;
            const host = endpoint.host;
            const port = endpoint.port;
            eachMember(endpoint, (waiting) => {
                if (waiting !== member) reply(waiting, { host, port, leader: false });
            });
        } else if (message.act === 'releaseServer') {
            release(key, endpoint, worker, data.error, data.code);
        }
    }
}

export function releaseWorkerServers(worker: Worker): void {
    const entries = MapPrototypeEntries(endpoints);
    for (
        let entry = MapIteratorPrototypeNext(entries);
        !entry.done;
        entry = MapIteratorPrototypeNext(entries)
    ) {
        release(entry.value[0], entry.value[1], worker);
    }
}
