declare module 'tuki:events/ops' {
    /** Milliseconds since the runtime started, coarsened to 100 microseconds. */
    export function eventTimeStamp(): number;

    /** Call `callback` after `delay` milliseconds without keeping the runtime alive. */
    export function scheduleUnreferencedTimeout(callback: () => void, delay: number): number;
    /** Call a callback after a delay while keeping the runtime alive. */
    export function scheduleTimeout(callback: () => void, delay: number): number;
    /** Cancel a timeout created by `scheduleTimeout`. */
    export function cancelTimeout(id: number): void;
}
