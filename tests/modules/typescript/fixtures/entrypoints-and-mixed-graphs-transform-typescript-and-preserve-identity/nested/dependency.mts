import { setImmediate } from 'timers/promises';

globalThis.loads = (globalThis.loads || 0) + 1;

export enum Answer {
    Value = 42,
}

export namespace Values {
    export const answer: number = Answer.Value;
}

export class Item {
    constructor(public value: number) {}
}

export const value: number = await setImmediate(Values.answer);
