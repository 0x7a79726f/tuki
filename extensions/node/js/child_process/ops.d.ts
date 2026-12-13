declare module 'tuki:node-stream/ops' {
    export function childSpawn(
        file: string,
        args: string[],
        cwd: string | undefined,
        env: string[],
        modes: string[],
        detached: boolean,
        hide: boolean,
        uid: number | undefined,
        gid: number | undefined,
        timeout: number,
        killSignal: number,
        argv0: string | undefined,
        verbatim: boolean,
    ): [unknown, number, Promise<[number | undefined, number | undefined, boolean]>];
    export function childSpawnSync(
        file: string,
        args: string[],
        cwd: string | undefined,
        env: string[],
        modes: string[],
        detached: boolean,
        hide: boolean,
        uid: number | undefined,
        gid: number | undefined,
        timeout: number,
        killSignal: number,
        argv0: string | undefined,
        verbatim: boolean,
        input: Uint8Array,
        max: number,
    ): [
        number,
        number | undefined,
        number | undefined,
        Uint8Array | undefined,
        Uint8Array | undefined,
        string | undefined,
    ];
    export function childRead(handle: unknown, fd: number, size: number): Promise<Uint8Array>;
    export function childWrite(handle: unknown, bytes: Uint8Array): Promise<void>;
    export function childClosePipe(handle: unknown, fd: number): void;
    export function childKill(handle: unknown, signal: number): boolean;
    export function childRef(handle: unknown, referenced: boolean): void;
}
