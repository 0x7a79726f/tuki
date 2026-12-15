declare module 'tuki:node-wasi/ops' {
    export function wasiNew(
        args: string[],
        env: string[],
        preopens: string[],
        stdin: number,
        stdout: number,
        stderr: number,
    ): unknown;
    export function wasiSetMemory(state: unknown, handle: unknown): boolean;
    export function wasiArgsGet(state: unknown, argv: number, buffer: number): number;
    export function wasiArgsSizesGet(state: unknown, count: number, size: number): number;
    export function wasiClockResGet(state: unknown, clock: number, resolution: number): number;
    export function wasiClockTimeGet(
        state: unknown,
        clock: number,
        precision: bigint,
        time: number,
    ): number;
    export function wasiEnvironGet(state: unknown, environ: number, buffer: number): number;
    export function wasiEnvironSizesGet(state: unknown, count: number, size: number): number;
    export function wasiFdAdvise(
        state: unknown,
        fd: number,
        offset: bigint,
        len: bigint,
        advice: number,
    ): number;
    export function wasiFdAllocate(state: unknown, fd: number, offset: bigint, len: bigint): number;
    export function wasiFdClose(state: unknown, fd: number): number;
    export function wasiFdDatasync(state: unknown, fd: number): number;
    export function wasiFdFdstatGet(state: unknown, fd: number, buffer: number): number;
    export function wasiFdFdstatSetFlags(state: unknown, fd: number, flags: number): number;
    export function wasiFdFdstatSetRights(
        state: unknown,
        fd: number,
        base: bigint,
        inheriting: bigint,
    ): number;
    export function wasiFdFilestatGet(state: unknown, fd: number, buffer: number): number;
    export function wasiFdFilestatSetSize(state: unknown, fd: number, size: bigint): number;
    export function wasiFdFilestatSetTimes(
        state: unknown,
        fd: number,
        atim: bigint,
        mtim: bigint,
        flags: number,
    ): number;
    export function wasiFdPread(
        state: unknown,
        fd: number,
        iovs: number,
        len: number,
        offset: bigint,
        nread: number,
    ): number;
    export function wasiFdPrestatGet(state: unknown, fd: number, buffer: number): number;
    export function wasiFdPrestatDirName(
        state: unknown,
        fd: number,
        path: number,
        len: number,
    ): number;
    export function wasiFdPwrite(
        state: unknown,
        fd: number,
        iovs: number,
        len: number,
        offset: bigint,
        written: number,
    ): number;
    export function wasiFdRead(
        state: unknown,
        fd: number,
        iovs: number,
        len: number,
        nread: number,
    ): number;
    export function wasiFdReaddir(
        state: unknown,
        fd: number,
        buffer: number,
        len: number,
        cookie: bigint,
        bufused: number,
    ): number;
    export function wasiFdRenumber(state: unknown, from: number, to: number): number;
    export function wasiFdSeek(
        state: unknown,
        fd: number,
        offset: bigint,
        whence: number,
        result: number,
    ): number;
    export function wasiFdSync(state: unknown, fd: number): number;
    export function wasiFdTell(state: unknown, fd: number, result: number): number;
    export function wasiFdWrite(
        state: unknown,
        fd: number,
        iovs: number,
        len: number,
        written: number,
    ): number;
    export function wasiPathCreateDirectory(
        state: unknown,
        fd: number,
        path: number,
        len: number,
    ): number;
    export function wasiPathFilestatGet(
        state: unknown,
        fd: number,
        flags: number,
        path: number,
        len: number,
        buffer: number,
    ): number;
    export function wasiPathFilestatSetTimes(
        state: unknown,
        fd: number,
        flags: number,
        path: number,
        len: number,
        atim: bigint,
        mtim: bigint,
        fstFlags: number,
    ): number;
    export function wasiPathLink(
        state: unknown,
        oldFd: number,
        oldFlags: number,
        oldPath: number,
        oldLen: number,
        newFd: number,
        newPath: number,
        newLen: number,
    ): number;
    export function wasiPathOpen(
        state: unknown,
        dirfd: number,
        dirflags: number,
        path: number,
        len: number,
        oflags: number,
        base: bigint,
        inheriting: bigint,
        fdflags: number,
        result: number,
    ): number;
    export function wasiPathReadlink(
        state: unknown,
        fd: number,
        path: number,
        len: number,
        buffer: number,
        bufferLen: number,
        bufused: number,
    ): number;
    export function wasiPathRemoveDirectory(
        state: unknown,
        fd: number,
        path: number,
        len: number,
    ): number;
    export function wasiPathRename(
        state: unknown,
        oldFd: number,
        oldPath: number,
        oldLen: number,
        newFd: number,
        newPath: number,
        newLen: number,
    ): number;
    export function wasiPathSymlink(
        state: unknown,
        oldPath: number,
        oldLen: number,
        fd: number,
        newPath: number,
        newLen: number,
    ): number;
    export function wasiPathUnlinkFile(
        state: unknown,
        fd: number,
        path: number,
        len: number,
    ): number;
    export function wasiPollOneoff(
        state: unknown,
        input: number,
        output: number,
        count: number,
        nevents: number,
    ): number;
    export function wasiProcExit(state: unknown, code: number): number;
    export function wasiProcRaise(state: unknown, signal: number): number;
    export function wasiRandomGet(state: unknown, buffer: number, len: number): number;
    export function wasiSchedYield(state: unknown): number;
    export function wasiSockAccept(
        state: unknown,
        fd: number,
        flags: number,
        result: number,
    ): number;
    export function wasiSockRecv(
        state: unknown,
        fd: number,
        data: number,
        dataLen: number,
        flags: number,
        datalen: number,
        roflags: number,
    ): number;
    export function wasiSockSend(
        state: unknown,
        fd: number,
        data: number,
        dataLen: number,
        flags: number,
        datalen: number,
    ): number;
    export function wasiSockShutdown(state: unknown, fd: number, how: number): number;
}
