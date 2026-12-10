import { enqueueMicrotask } from 'tuki:core/ops';
import { primordials } from 'tuki:core/primordials';

const { TypeError } = primordials;

export function queueMicrotask(callback: () => void): void {
    if (typeof callback !== 'function') {
        throw new TypeError('Callback must be a function');
    }

    enqueueMicrotask(callback);
}
