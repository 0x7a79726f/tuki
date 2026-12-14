import { primordials } from 'tuki:core/primordials';
import {
    close,
    console,
    DOMStorage,
    Network,
    NetworkResources,
    open,
    Session as CallbackSession,
    url,
    waitForDebugger,
} from 'node:inspector';

const { Promise: PromiseCtor, ReflectApply } = primordials;

const callbackPost = CallbackSession.prototype.post;

export class Session extends CallbackSession {
    // The promise API returns a promise instead of taking a callback.
    post(method: unknown, params?: unknown): Promise<unknown> {
        return new PromiseCtor((resolve, reject) => {
            const callback = (error: unknown, result: unknown) => {
                if (error) reject(error);
                else resolve(result);
            };

            ReflectApply(callbackPost, this, [method, params, callback]);
        });
    }
}

export { open, close, url, waitForDebugger, console, Network, NetworkResources, DOMStorage };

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
