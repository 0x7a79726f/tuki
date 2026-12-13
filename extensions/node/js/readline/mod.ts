import { invalidArgType } from 'tuki:node/errors';
import {
    InterfaceCore,
    clearLine,
    clearScreenDown,
    cursorTo,
    emitKeypressEvents,
    moveCursor,
} from 'tuki:node-stream/readline';
import promises from 'node:readline/promises';

export class Interface extends InterfaceCore {
    question(query: string, options: any, callback?: (answer: string) => void): void {
        if (typeof options === 'function') {
            callback = options;
            options = undefined;
        }
        if (typeof callback !== 'function')
            throw invalidArgType('callback', 'of type function', callback);
        this.ask(query, options?.signal, callback);
    }
}

export function createInterface(input: any, output?: any, completer?: any, terminal?: boolean) {
    return new Interface(input, output, completer, terminal);
}

export { clearLine, clearScreenDown, cursorTo, emitKeypressEvents, moveCursor, promises };
export default {
    Interface,
    createInterface,
    clearLine,
    clearScreenDown,
    cursorTo,
    emitKeypressEvents,
    moveCursor,
    promises,
};
