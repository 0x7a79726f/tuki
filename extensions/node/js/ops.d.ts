declare module 'tuki:node/ops' {
    export interface ProcessConfig {
        argv: string[];
        argv0: string;
        execArgv: string[];
        execPath: string;
        env: [string, string][];
        pid: number;
        ppid: number;
        platform: string;
        arch: string;
        tukiVersion: string;
        tukiCommitHash: string | undefined;
        quickjsVersion: string;
    }

    export function processConfig(): ProcessConfig;
    export function processCwd(): string;
    export function processHrtime(): [number, number];
    export function processUptime(): number;
    export function processMemoryUsage(): [number, number, number, number];
    export function processRss(): number;
    export function processExit(code: number): never;
    export function processSetExitCode(code: number | undefined): void;
    export function queueNextTick(callback: Function, args?: unknown[]): void;
}
