declare module 'tuki:node-stream/ops' {
    export function ipcListen(): [unknown, string, string];
    export function ipcChild(): unknown | undefined;
    export function ipcRead(handle: unknown): Promise<string | undefined>;
    export function ipcSend(handle: unknown, message: string): Promise<void>;
    export function ipcClose(handle: unknown): void;
    export function ipcRef(handle: unknown, referenced: boolean): void;
}
