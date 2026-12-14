declare module 'tuki:fs/ops' {
    export function readFileSync(path: string, flags: number): Uint8Array;
    export function readFileAsync(path: string, flags: number): Promise<Uint8Array>;
    export function writeFileSync(
        path: string,
        bytes: Uint8Array,
        flags: number,
        mode: number,
    ): void;
    export function writeFileAsync(
        path: string,
        bytes: Uint8Array,
        flags: number,
        mode: number,
    ): Promise<void>;
    export function pathSync(
        operation: number,
        path: string,
        dest: string,
        flags: number,
        mode: number,
        length: number,
    ): any;
    export function pathAsync(
        operation: number,
        path: string,
        dest: string,
        flags: number,
        mode: number,
        length: number,
    ): Promise<any>;
    export function pathTimesSync(
        path: string,
        atime: number,
        mtime: number,
        follow: boolean,
    ): void;
    export function pathTimesAsync(
        path: string,
        atime: number,
        mtime: number,
        follow: boolean,
    ): Promise<void>;
    export function fdOpen(path: string, flags: number, mode: number): number;
    export function fdOpenAsync(path: string, flags: number, mode: number): Promise<number>;
    export function fdClose(fd: number): void;
    export function fdCloseAsync(fd: number): Promise<void>;
    export function fdSync(
        fd: number,
        op: string,
        pos: number,
        a: number,
        b: number,
        bytes: Uint8Array,
    ): any;
    export function fdAsync(
        fd: number,
        op: string,
        pos: number,
        a: number,
        b: number,
        bytes: Uint8Array,
    ): Promise<any>;
    export function fsConstants(): Record<string, number>;
    export function internalModuleStat(path: string): number;
    /** An open directory stream for `fs.Dir`. */
    export type NativeDir = { readonly __nativeDir: unique symbol };
    export function dirOpenSync(path: string): NativeDir;
    export function dirOpenAsync(path: string): Promise<NativeDir>;
    /** Alternating names and dirent types, or undefined at the end of the directory. */
    export function dirReadSync(handle: NativeDir, count: number): any[] | undefined;
    export function dirReadAsync(handle: NativeDir, count: number): Promise<any[] | undefined>;
    export function dirClose(handle: NativeDir): void;
    /** Throws an fs error context when the path cannot be watched. */
    export function fsWatchStart(path: string, recursive: boolean, persistent: boolean): number;
    /** Alternating kinds (`rename`, `change`, `error`) and names; empty once closed. */
    export function fsWatchWait(id: number): Promise<string[]>;
    export function fsWatchRef(id: number, referenced: boolean): void;
    export function fsWatchClose(id: number): void;
}
