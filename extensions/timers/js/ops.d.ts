declare module 'tuki:timers/ops' {
    export function scheduleTimer(callback: () => void, delay: number, repeat: boolean): number;
    export function refreshTimer(
        id: number,
        callback: () => void,
        delay: number,
        repeat: boolean,
        referenced: boolean,
    ): void;
    export function scheduleImmediate(callback: () => void): number;
    export function setTimerReferenced(id: number, referenced: boolean): void;
    export function timerHasRef(id: number): boolean;
    export function timerStart(id: number): number | null;
    export function setTimerStart(id: number, start: number): void;
    export function cancelTimer(id: number, immediate: boolean): void;
}
