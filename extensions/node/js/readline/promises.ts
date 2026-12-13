import { primordials } from 'tuki:core/primordials';
import { invalidArgType } from 'tuki:node/errors';
import {
    InterfaceCore,
    clearLineSequence,
    clearScreenSequence,
    cursorSequence,
    moveSequence,
} from 'tuki:node-stream/readline';

const { Promise: PromiseCtor, PromiseResolve } = primordials;

export class Interface extends InterfaceCore {
    question(query: string, options?: { signal?: AbortSignal }): Promise<string> {
        return new PromiseCtor((resolve, reject) =>
            this.ask(query, options?.signal, resolve, reject),
        );
    }
}

export function createInterface(input: any, output?: any, completer?: any, terminal?: boolean) {
    return new Interface(input, output, completer, terminal);
}

export class Readline {
    #stream: any;
    #autoCommit: boolean;
    #pending = '';

    constructor(stream: any, options?: { autoCommit?: boolean }) {
        if (!stream || typeof stream.write !== 'function')
            throw invalidArgType('stream', 'an instance of Writable', stream);
        if (options?.autoCommit !== undefined && typeof options.autoCommit !== 'boolean')
            throw invalidArgType('options.autoCommit', 'of type boolean', options.autoCommit);
        this.#stream = stream;
        this.#autoCommit = options?.autoCommit ?? false;
    }

    #queue(sequence: string): this {
        if (this.#autoCommit) {
            if (sequence) this.#stream.write(sequence);
        } else {
            this.#pending += sequence;
        }
        return this;
    }

    cursorTo(x: number, y?: number): this {
        return this.#queue(cursorSequence(x, y));
    }

    moveCursor(dx: number, dy: number): this {
        return this.#queue(moveSequence(dx, dy));
    }

    clearLine(dir: number): this {
        return this.#queue(clearLineSequence(dir));
    }

    clearScreenDown(): this {
        return this.#queue(clearScreenSequence);
    }

    rollback(): this {
        this.#pending = '';
        return this;
    }

    commit(): Promise<void> {
        const pending = this.#pending;
        this.#pending = '';
        if (!pending) return PromiseResolve(undefined);
        return new PromiseCtor((resolve, reject) => {
            this.#stream.write(pending, (error) => (error ? reject(error) : resolve(undefined)));
        });
    }
}

export default { Interface, createInterface, Readline };
