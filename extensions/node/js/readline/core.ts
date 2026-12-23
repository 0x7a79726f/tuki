import { primordials } from 'tuki:core/primordials';
import { codedError, invalidArgType, outOfRange } from 'tuki:node/errors';
import { queueNextTick } from 'tuki:node/ops';
import { EventEmitter, on as eventsOn } from 'node:events';
import { StringDecoder } from 'node:string_decoder';

const {
    ArrayIsArray,
    ArrayPrototypeSlice,
    ArrayPrototypeIndexOf,
    ArrayPrototypeSplice,
    ArrayPrototypeUnshift,
    DateNow,
    Error,
    MathMax,
    MathMin,
    MathTrunc,
    NumberIsFinite,
    PromiseResolve,
    PromiseReject,
    PromisePrototypeThen,
    RegExpPrototypeExec,
    StringPrototypeSlice,
    StringPrototypeCharCodeAt,
    StringPrototypeCodePointAt,
    StringPrototypeToLowerCase,
    StringPrototypeStartsWith,
    SymbolAsyncIterator,
    WeakMap,
    WeakMapPrototypeHas,
    WeakMapPrototypeSet,
} = primordials;
const Emitter = EventEmitter as any;
const CSI = '\x1b[';

export function closedError() {
    return codedError(Error, 'ERR_USE_AFTER_CLOSE', 'readline was closed');
}

function abortError(signal: AbortSignal) {
    const error = codedError(Error, 'ABORT_ERR', 'The operation was aborted');
    error.name = 'AbortError';
    (error as any).cause = signal.reason;
    return error;
}

function coordinate(value: unknown, name: string): number {
    if (typeof value !== 'number') throw invalidArgType(name, 'of type number', value);
    if (!NumberIsFinite(value)) throw outOfRange(name, 'a finite number', value);
    return MathTrunc(value);
}

export function cursorSequence(x: number, y?: number): string {
    const column = coordinate(x, 'x') + 1;
    return y == null ? CSI + column + 'G' : CSI + (coordinate(y, 'y') + 1) + ';' + column + 'H';
}

export function moveSequence(dx: number, dy: number): string {
    dx = coordinate(dx, 'dx');
    dy = coordinate(dy, 'dy');
    let result = '';
    if (dx < 0) result += CSI + -dx + 'D';
    else if (dx > 0) result += CSI + dx + 'C';
    if (dy < 0) result += CSI + -dy + 'A';
    else if (dy > 0) result += CSI + dy + 'B';
    return result;
}

export function clearLineSequence(dir: number): string {
    dir = coordinate(dir, 'dir');
    return CSI + (dir < 0 ? '1K' : dir > 0 ? '0K' : '2K');
}

export const clearScreenSequence = CSI + '0J';

function writeOutput(stream: any, sequence: string, callback?: Function): boolean {
    if (callback !== undefined && typeof callback !== 'function')
        throw invalidArgType('callback', 'of type function', callback);
    if (stream == null || sequence === '') {
        if (callback) queueNextTick(callback);
        return true;
    }
    return stream.write(sequence, callback);
}

export function cursorTo(stream: any, x?: number, y?: number | Function, callback?: Function) {
    if (typeof y === 'function') {
        callback = y;
        y = undefined;
    }
    return writeOutput(
        stream,
        stream == null || x == null ? '' : cursorSequence(x, y as number),
        callback,
    );
}

export function moveCursor(stream: any, dx: number, dy: number, callback?: Function) {
    return writeOutput(stream, stream == null ? '' : moveSequence(dx, dy), callback);
}

export function clearLine(stream: any, dir: number, callback?: Function) {
    return writeOutput(stream, stream == null ? '' : clearLineSequence(dir), callback);
}

export function clearScreenDown(stream: any, callback?: Function) {
    return writeOutput(stream, clearScreenSequence, callback);
}

interface Key {
    sequence?: string;
    name?: string;
    ctrl?: boolean;
    meta?: boolean;
    shift?: boolean;
    code?: string;
}

function characterKey(character: string, meta = false): Key {
    const key: Key = {
        sequence: (meta ? '\x1b' : '') + character,
        ctrl: false,
        meta,
        shift: false,
    };
    const code = StringPrototypeCharCodeAt(character, 0);
    if (character === '\r') key.name = 'return';
    else if (character === '\n') key.name = 'enter';
    else if (character === '\t') key.name = 'tab';
    else if (character === '\x7f' || character === '\b') key.name = 'backspace';
    else if (character === ' ') key.name = 'space';
    else if (code >= 1 && code <= 26) {
        key.name = 'abcdefghijklmnopqrstuvwxyz'[code - 1];
        key.ctrl = true;
    } else if (code >= 65 && code <= 90) {
        key.name = StringPrototypeToLowerCase(character);
        key.shift = true;
    } else if (code >= 97 && code <= 122) key.name = character;
    return key;
}

function keyName(suffix: string): string {
    switch (suffix) {
        case 'A':
            return 'up';
        case 'B':
            return 'down';
        case 'C':
            return 'right';
        case 'D':
            return 'left';
        case 'H':
        case '1~':
        case '7~':
            return 'home';
        case 'F':
        case '4~':
        case '8~':
            return 'end';
        case '2~':
            return 'insert';
        case '3~':
            return 'delete';
        case '5~':
            return 'pageup';
        case '6~':
            return 'pagedown';
        case 'Z':
            return 'tab';
        case 'P':
        case '11~':
            return 'f1';
        case 'Q':
        case '12~':
            return 'f2';
        case 'R':
        case '13~':
            return 'f3';
        case 'S':
        case '14~':
            return 'f4';
        default:
            return 'undefined';
    }
}

class KeyParser {
    #pending = '';
    feed(text: string, emit: (character: string | undefined, key: Key) => void) {
        const data = this.#pending + text;
        this.#pending = '';
        let i = 0;
        while (i < data.length) {
            const start = i;
            if (data[i] === '\x1b') {
                if (i + 1 === data.length) {
                    this.#pending = '\x1b';
                    return;
                }
                const prefix = data[i + 1];
                if (prefix === '[' || prefix === 'O') {
                    i += 2;
                    while (i < data.length) {
                        const code = StringPrototypeCharCodeAt(data, i);
                        if (code >= 0x40 && code <= 0x7e) break;
                        if (code < 0x20 || code > 0x3f) break;
                        i++;
                    }
                    if (i === data.length) {
                        if (data.length - start <= 64)
                            this.#pending = StringPrototypeSlice(data, start);
                        return;
                    }
                    const body = StringPrototypeSlice(data, start + 2, ++i);
                    const match = RegExpPrototypeExec(/^([0-9]*)(?:;([0-9]+))?([A-Za-z~])$/, body);
                    if (match) {
                        const suffix = match[3] === '~' ? match[1] + '~' : match[3];
                        const modifier = match[2] ? +match[2] - 1 : 0;
                        emit(undefined, {
                            sequence: StringPrototypeSlice(data, start, i),
                            code: prefix + suffix,
                            name: keyName(suffix),
                            ctrl: !!(modifier & 4),
                            meta: !!(modifier & 2),
                            shift: suffix === 'Z' || !!(modifier & 1),
                        });
                    }
                    continue;
                }
                i++;
                const width = StringPrototypeCodePointAt(data, i) > 0xffff ? 2 : 1;
                const character = StringPrototypeSlice(data, i, i + width);
                i += width;
                emit(undefined, characterKey(character, true));
                continue;
            }
            const width = StringPrototypeCodePointAt(data, i) > 0xffff ? 2 : 1;
            const character = StringPrototypeSlice(data, i, i + width);
            i += width;
            emit(character, characterKey(character));
        }
    }
}

const keypressStreams = new WeakMap<object, boolean>();

export function emitKeypressEvents(stream: any, _iface?: any): void {
    if (stream == null || typeof stream.on !== 'function')
        throw invalidArgType('stream', 'an instance of Readable', stream);
    if (WeakMapPrototypeHas(keypressStreams, stream)) return;
    WeakMapPrototypeSet(keypressStreams, stream, true);
    const decoder = new StringDecoder('utf8');
    const parser = new KeyParser();
    let listening = false;
    const data = (chunk) => {
        if (stream.listenerCount('keypress') === 0) {
            stream.removeListener('data', data);
            listening = false;
            return;
        }
        parser.feed(decoder.write(chunk), (character, key) =>
            stream.emit('keypress', character, key),
        );
    };
    const start = () => {
        if (listening) return;
        listening = true;
        stream.on('data', data);
    };
    stream.on('newListener', (name) => {
        if (name === 'keypress') start();
    });
    if (stream.listenerCount('keypress')) start();
}

interface Question {
    answer: (line: string) => void;
    cancel?: (reason: unknown) => void;
    cleanup?: () => void;
    previousPrompt: string;
}

function previousCharacter(text: string, index: number): number {
    if (index <= 0) return 0;
    const code = StringPrototypeCharCodeAt(text, index - 1);
    if (code >= 0xdc00 && code <= 0xdfff && index >= 2) {
        const high = StringPrototypeCharCodeAt(text, index - 2);
        if (high >= 0xd800 && high <= 0xdbff) return index - 2;
    }
    return index - 1;
}

export class InterfaceCore extends Emitter {
    input: any;
    output: any;
    terminal: boolean;
    line = '';
    cursor: number | undefined;
    closed = false;
    paused = false;
    history: string[];
    historyIndex = -1;
    historySize: number;
    removeHistoryDuplicates: boolean;
    #prompt: string;
    #crlfDelay: number;
    #lastCR: number | undefined;
    #decoder = new StringDecoder('utf8');
    #parser = new KeyParser();
    #question: Question | undefined;
    #completer: any;
    #signal: AbortSignal | undefined;
    #raw = false;
    #savedLine = '';
    #prevRows = 0;

    constructor(input: any, output?: any, completer?: any, terminal?: boolean) {
        super();
        const options =
            input && typeof input.on === 'function'
                ? { input, output, completer, terminal }
                : input;
        if (
            !options?.input ||
            typeof options.input.on !== 'function' ||
            typeof options.input.resume !== 'function' ||
            typeof options.input.pause !== 'function'
        )
            throw invalidArgType('input', 'an instance of Readable', options?.input);
        if (options.output != null && typeof options.output.write !== 'function')
            throw invalidArgType('output', 'an instance of Writable', options.output);
        this.input = options.input;
        this.output = options.output;
        this.terminal = !!(options.terminal ?? this.output?.isTTY);
        this.cursor = this.terminal ? 0 : undefined;
        this.#prompt = options.prompt ?? '> ';
        if (typeof this.#prompt !== 'string')
            throw invalidArgType('prompt', 'of type string', this.#prompt);
        this.#completer = options.completer;
        if (this.#completer != null && typeof this.#completer !== 'function')
            throw invalidArgType('completer', 'of type function', this.#completer);
        const delay = options.crlfDelay ?? 100;
        if (typeof delay !== 'number') throw invalidArgType('crlfDelay', 'of type number', delay);
        this.#crlfDelay = MathMax(100, delay || 100);
        this.historySize = options.historySize ?? 30;
        if (typeof this.historySize !== 'number')
            throw invalidArgType('historySize', 'of type number', this.historySize);
        if (!NumberIsFinite(this.historySize) || this.historySize < 0)
            throw outOfRange('historySize', 'a non-negative finite number', this.historySize);
        this.historySize = MathTrunc(this.historySize);
        if (options.history !== undefined && !ArrayIsArray(options.history))
            throw invalidArgType('history', 'an instance of Array', options.history);
        this.history = this.terminal
            ? ArrayPrototypeSlice(options.history ?? [], 0, this.historySize)
            : [];
        this.removeHistoryDuplicates = !!options.removeHistoryDuplicates;
        this.#signal = options.signal;
        if (this.#signal != null && typeof this.#signal.addEventListener !== 'function')
            throw invalidArgType('signal', 'an instance of AbortSignal', this.#signal);
        if (this.terminal && typeof this.input.setRawMode === 'function') {
            this.input.setRawMode(true);
            this.#raw = true;
        }
        this.input.on('error', this.#onError);
        this.input.on('end', this.#onEnd);
        this.input.on('data', this.#onData);
        this.#signal?.addEventListener('abort', this.#onAbort, { once: true });
        if (this.#signal?.aborted || this.input.readableEnded) queueNextTick(this.#onAbort);
        else this.input.resume();
    }

    #onAbort = () => this.close();
    #onError = (error) => this.emit('error', error);
    #onData = (chunk) => {
        if (this.closed) return;
        const text = this.#decoder.write(chunk);
        if (this.terminal) this.#parser.feed(text, (character, key) => this.#key(character, key));
        else this.#consume(text);
    };
    #onEnd = () => {
        if (this.closed) return;
        const text = this.#decoder.end();
        if (this.terminal) this.#parser.feed(text, (character, key) => this.#key(character, key));
        else this.#consume(text);
        if (this.line !== '') this.#submit();
        this.close();
    };

    #consume(text: string) {
        let start = 0;
        for (let i = 0; i < text.length && !this.closed; i++) {
            const character = text[i];
            if (this.#lastCR !== undefined) {
                const skip = character === '\n' && DateNow() - this.#lastCR <= this.#crlfDelay;
                this.#lastCR = undefined;
                if (skip) {
                    start = i + 1;
                    continue;
                }
            }
            if (character !== '\r' && character !== '\n') continue;
            this.line += StringPrototypeSlice(text, start, i);
            start = i + 1;
            if (character === '\r') this.#lastCR = DateNow();
            this.#submit();
        }
        if (!this.closed) this.line += StringPrototypeSlice(text, start);
    }

    #submit() {
        const line = this.line;
        this.line = '';
        if (this.terminal) {
            this.cursor = 0;
            this.historyIndex = -1;
            this.#savedLine = '';
            this.#prevRows = 0;
            if (line && this.historySize > 0 && line !== this.history[0]) {
                if (this.removeHistoryDuplicates) {
                    let index = ArrayPrototypeIndexOf(this.history, line);
                    while (index !== -1) {
                        ArrayPrototypeSplice(this.history, index, 1);
                        index = ArrayPrototypeIndexOf(this.history, line);
                    }
                }
                ArrayPrototypeUnshift(this.history, line);
                if (this.history.length > this.historySize) this.history.length = this.historySize;
                this.emit('history', this.history);
            }
        }
        const question = this.#question;
        if (question) {
            this.#question = undefined;
            question.cleanup?.();
            this.#prompt = question.previousPrompt;
            question.answer(line);
        } else {
            this.emit('line', line);
        }
    }

    #columns(): number | undefined {
        const columns = this.output?.columns;
        return typeof columns === 'number' && columns > 0 ? columns : undefined;
    }

    #displayPos(width: number): { rows: number; cols: number } {
        const columns = this.#columns();
        if (columns === undefined) return { rows: 0, cols: width };
        return { rows: MathTrunc(width / columns), cols: width % columns };
    }

    #refresh() {
        if (!this.output) return;
        const columns = this.#columns();
        const cursorPos = this.getCursorPos();

        if (columns === undefined) {
            this.output.write(
                '\r' +
                    clearLineSequence(0) +
                    this.#prompt +
                    this.line +
                    cursorSequence(cursorPos.cols),
            );
            this.#prevRows = 0;
            return;
        }

        const line = this.#prompt + this.line;
        const linePos = this.#displayPos(line.length);

        if (this.#prevRows > 0) {
            this.output.write(moveSequence(0, -this.#prevRows));
        }

        this.output.write(cursorSequence(0) + clearScreenSequence + line);

        // Force the terminal to allocate the next row when the line fills the width.
        if (linePos.cols === 0 && line.length > 0) {
            this.output.write(' ');
        }

        this.output.write(cursorSequence(cursorPos.cols));
        const rowsBelow = linePos.rows - cursorPos.rows;

        if (rowsBelow > 0) {
            this.output.write(moveSequence(0, -rowsBelow));
        }

        this.#prevRows = cursorPos.rows;
    }

    #insert(text: string) {
        const cursor = this.cursor ?? this.line.length;
        this.line =
            StringPrototypeSlice(this.line, 0, cursor) +
            text +
            StringPrototypeSlice(this.line, cursor);
        this.cursor = cursor + text.length;
        this.#refresh();
    }

    #history(direction: number) {
        if (this.historyIndex === -1) this.#savedLine = this.line;
        const index = MathMin(this.history.length - 1, MathMax(-1, this.historyIndex + direction));
        this.historyIndex = index;
        this.line = index < 0 ? this.#savedLine : this.history[index];
        this.cursor = this.line.length;
        this.#refresh();
    }

    #complete() {
        if (!this.#completer) {
            this.#insert('\t');
            return;
        }
        const prefix = StringPrototypeSlice(this.line, 0, this.cursor);
        const apply = (result) => {
            if (this.closed || !ArrayIsArray(result) || !ArrayIsArray(result[0])) return;
            const matches = result[0];
            const partial = result[1];
            if (
                matches.length === 1 &&
                typeof partial === 'string' &&
                typeof matches[0] === 'string' &&
                StringPrototypeStartsWith(matches[0], partial)
            ) {
                this.#insert(StringPrototypeSlice(matches[0], partial.length));
            } else if (matches.length > 1 && this.output) {
                let display = '\r\n';
                for (let i = 0; i < matches.length; i++) display += matches[i] + '\t';
                this.output.write(display + '\r\n');
                this.#prevRows = 0;
                this.#refresh();
            }
        };
        const fail = (error) => this.emit('error', error);
        if (this.#completer.length >= 2) {
            this.#completer(prefix, (error, result) => (error ? fail(error) : apply(result)));
        } else {
            const result = this.#completer(prefix);
            if (ArrayIsArray(result)) apply(result);
            else PromisePrototypeThen(PromiseResolve(result), apply, fail);
        }
    }

    #key(character: string | undefined, key: Key) {
        if (this.closed) return;
        const cursor = this.cursor ?? this.line.length;
        if (key.name === 'return' || key.name === 'enter') {
            if (
                key.name === 'enter' &&
                this.#lastCR !== undefined &&
                DateNow() - this.#lastCR <= this.#crlfDelay
            ) {
                this.#lastCR = undefined;
                return;
            }
            this.#lastCR = key.name === 'return' ? DateNow() : undefined;
            this.output?.write('\r\n');
            this.#submit();
            return;
        }
        this.#lastCR = undefined;
        if (key.ctrl && key.name === 'c') {
            if (this.listenerCount('SIGINT')) this.emit('SIGINT');
            else this.close();
            return;
        }
        if (key.ctrl && key.name === 'd' && this.line === '') {
            this.close();
            return;
        }
        if (key.name === 'left' || (key.ctrl && key.name === 'b')) {
            this.cursor = previousCharacter(this.line, cursor);
        } else if (key.name === 'right' || (key.ctrl && key.name === 'f')) {
            this.cursor = MathMin(
                this.line.length,
                cursor + (StringPrototypeCodePointAt(this.line, cursor) > 0xffff ? 2 : 1),
            );
        } else if (key.name === 'home' || (key.ctrl && key.name === 'a')) {
            this.cursor = 0;
        } else if (key.name === 'end' || (key.ctrl && key.name === 'e')) {
            this.cursor = this.line.length;
        } else if (key.name === 'backspace' || (key.ctrl && key.name === 'h')) {
            const start = previousCharacter(this.line, cursor);
            this.line =
                StringPrototypeSlice(this.line, 0, start) + StringPrototypeSlice(this.line, cursor);
            this.cursor = start;
        } else if (key.name === 'delete' || (key.ctrl && key.name === 'd')) {
            const end = cursor + (StringPrototypeCodePointAt(this.line, cursor) > 0xffff ? 2 : 1);
            this.line =
                StringPrototypeSlice(this.line, 0, cursor) + StringPrototypeSlice(this.line, end);
        } else if (key.ctrl && key.name === 'u') {
            this.line = StringPrototypeSlice(this.line, cursor);
            this.cursor = 0;
        } else if (key.ctrl && key.name === 'k') {
            this.line = StringPrototypeSlice(this.line, 0, cursor);
        } else if (key.name === 'up' || (key.ctrl && key.name === 'p')) {
            this.#history(1);
            return;
        } else if (key.name === 'down' || (key.ctrl && key.name === 'n')) {
            this.#history(-1);
            return;
        } else if (key.name === 'tab' && !key.ctrl && !key.meta) {
            this.#complete();
            return;
        } else if (
            character &&
            !key.ctrl &&
            !key.meta &&
            StringPrototypeCharCodeAt(character, 0) >= 32
        ) {
            this.#insert(character);
            return;
        } else {
            return;
        }
        this.#refresh();
    }

    getPrompt(): string {
        return this.#prompt;
    }

    setPrompt(prompt: string): void {
        if (typeof prompt !== 'string') throw invalidArgType('prompt', 'of type string', prompt);
        this.#prompt = prompt;
    }

    prompt(preserveCursor = false): void {
        if (this.closed) return;
        this.resume();
        if (this.terminal) {
            if (!preserveCursor) this.cursor = 0;
            this.#refresh();
        } else this.output?.write(this.#prompt);
    }

    getCursorPos(): { rows: number; cols: number } {
        return this.#displayPos(this.#prompt.length + (this.cursor ?? 0));
    }

    pause(): this {
        if (!this.paused && !this.closed) {
            this.paused = true;
            this.input.pause();
            this.emit('pause');
        }
        return this;
    }

    resume(): this {
        if (this.paused && !this.closed) {
            this.paused = false;
            this.input.resume();
            this.emit('resume');
        }
        return this;
    }

    close(): void {
        if (this.closed) return;
        this.closed = true;
        if (!this.paused) {
            this.paused = true;
            this.input.pause();
            this.emit('pause');
        }
        this.input.removeListener('data', this.#onData);
        this.input.removeListener('end', this.#onEnd);
        this.input.removeListener('error', this.#onError);
        this.#signal?.removeEventListener('abort', this.#onAbort);
        if (this.#raw) {
            this.#raw = false;
            this.input.setRawMode(false);
        }
        const question = this.#question;
        if (question) {
            this.#question = undefined;
            this.#prompt = question.previousPrompt;
            question.cleanup?.();
            question.cancel?.(closedError());
        }
        this.emit('close');
    }

    write(data?: string | ArrayBufferView, key?: Key): void {
        if (this.closed) throw closedError();
        this.resume();
        if (this.terminal && key?.name) this.#key(typeof data === 'string' ? data : undefined, key);
        else if (data != null) this.#onData(data);
    }

    protected ask(
        query: string,
        signal: AbortSignal | undefined,
        answer: (line: string) => void,
        cancel?: (reason: unknown) => void,
    ): void {
        if (this.closed) throw closedError();
        if (typeof query !== 'string') throw invalidArgType('query', 'of type string', query);
        if (signal != null && typeof signal.addEventListener !== 'function')
            throw invalidArgType('options.signal', 'an instance of AbortSignal', signal);
        if (signal?.aborted) {
            cancel?.(abortError(signal));
            return;
        }
        if (this.#question) {
            this.prompt();
            return;
        }
        const question: Question = { answer, cancel, previousPrompt: this.#prompt };
        if (signal) {
            const abort = () => {
                if (this.#question !== question) return;
                this.#question = undefined;
                this.#prompt = question.previousPrompt;
                question.cleanup?.();
                cancel?.(abortError(signal));
            };
            question.cleanup = () => signal.removeEventListener('abort', abort);
            signal.addEventListener('abort', abort, { once: true });
        }
        this.#question = question;
        this.#prompt = query;
        this.prompt();
    }

    [SymbolAsyncIterator]() {
        const iterator = this.closed ? undefined : eventsOn(this, 'line', { close: ['close'] });
        return {
            next() {
                if (!iterator) return PromiseResolve({ value: undefined, done: true });
                return PromisePrototypeThen(iterator.next(), (result: any) =>
                    result.done ? result : { value: result.value[0], done: false },
                );
            },
            return() {
                iterator?.return();
                return PromiseResolve({ value: undefined, done: true });
            },
            throw(error: unknown) {
                iterator?.return();
                return PromiseReject(error);
            },
            [SymbolAsyncIterator]() {
                return this;
            },
        };
    }
}
