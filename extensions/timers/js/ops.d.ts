declare module 'tuki:timers/ops' {
    export function scheduleTimer(callback: () => void, delay: number, repeat: boolean): number;
    export function scheduleImmediate(callback: () => void): number;
    export function setTimerReferenced(id: number, referenced: boolean): void;
    export function timerHasRef(id: number): boolean;
    export function cancelTimer(id: number, immediate: boolean): void;
}
