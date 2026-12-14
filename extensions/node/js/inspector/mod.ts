// node:inspector for a runtime without an inspector backend. Nothing can listen or attach, so
// url() is undefined, opening or connecting throws ERR_INSPECTOR_NOT_AVAILABLE, and the
// functions that notify an attached frontend have no one to notify.
import { primordials } from 'tuki:core/primordials';
import { EventEmitter } from 'node:events';
import { codedError, validateFunction, validateObject, validateString } from 'tuki:node/errors';

const { Error } = primordials;
const Emitter = EventEmitter as any;

function notAvailable(): Error {
    return codedError(Error, 'ERR_INSPECTOR_NOT_AVAILABLE', 'Inspector is not available');
}

function notifyFrontend(_parameters?: unknown): void {}

export function open(_port?: number, _host?: string, _wait?: boolean): never {
    throw notAvailable();
}

export function close(): void {}

export function url(): string | undefined {
    return undefined;
}

export function waitForDebugger(): never {
    throw codedError(Error, 'ERR_INSPECTOR_NOT_ACTIVE', 'Inspector is not active');
}

// These console methods only report to a connected inspector frontend.
export const console = {
    debug: notifyFrontend,
    error: notifyFrontend,
    info: notifyFrontend,
    log: notifyFrontend,
    warn: notifyFrontend,
    dir: notifyFrontend,
    dirxml: notifyFrontend,
    table: notifyFrontend,
    trace: notifyFrontend,
    group: notifyFrontend,
    groupCollapsed: notifyFrontend,
    groupEnd: notifyFrontend,
    clear: notifyFrontend,
    count: notifyFrontend,
    countReset: notifyFrontend,
    assert: notifyFrontend,
    profile: notifyFrontend,
    profileEnd: notifyFrontend,
    time: notifyFrontend,
    timeLog: notifyFrontend,
    timeEnd: notifyFrontend,
    timeStamp: notifyFrontend,
    context: () => console,
};

export class Session extends Emitter {
    connect(): never {
        throw notAvailable();
    }

    connectToMainThread(): never {
        throw notAvailable();
    }

    post(method: unknown, params?: unknown, callback?: unknown): void {
        validateString(method, 'method');

        if (typeof params === 'function') {
            callback = params;
            params = undefined;
        }

        if (params !== undefined && params !== null) validateObject(params, 'params');
        if (callback !== undefined) validateFunction(callback, 'callback');

        throw codedError(Error, 'ERR_INSPECTOR_NOT_CONNECTED', 'Session is not connected');
    }

    disconnect(): void {}
}

export const Network = {
    requestWillBeSent: notifyFrontend,
    responseReceived: notifyFrontend,
    loadingFinished: notifyFrontend,
    loadingFailed: notifyFrontend,
    dataSent: notifyFrontend,
    dataReceived: notifyFrontend,
    webSocketCreated: notifyFrontend,
    webSocketClosed: notifyFrontend,
    webSocketHandshakeResponseReceived: notifyFrontend,
};

export const NetworkResources = {
    put: notifyFrontend,
};

export const DOMStorage = {
    domStorageItemAdded: notifyFrontend,
    domStorageItemRemoved: notifyFrontend,
    domStorageItemUpdated: notifyFrontend,
    domStorageItemsCleared: notifyFrontend,
    registerStorage: notifyFrontend,
};

export default {
    open,
    close,
    url,
    waitForDebugger,
    console,
    Session,
    Network,
    NetworkResources,
    DOMStorage,
};
