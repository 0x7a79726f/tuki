declare module 'tuki:node-stream/ops' {
    export function ipcListen(): [unknown, string, string];
    export function ipcChild(): unknown | undefined;
    export function ipcRead(handle: unknown): Promise<Uint8Array | undefined>;
    export function ipcSend(handle: unknown, message: Uint8Array): Promise<void>;
    export function ipcSerialize(value: unknown): Uint8Array;
    export function ipcDeserialize(record: Uint8Array): any;
    export function ipcClose(handle: unknown): void;
    export function ipcRef(handle: unknown, referenced: boolean): void;
}
