// Exposes native-backed streams to the test scripts, as an extension like Blob or an HTTP
// body would create them.
import { createNativeReadableStream, createNativeWritableStream } from 'tuki:streams/private';
import {
    chunkSource,
    delayedSource,
    failingSource,
    recordingSink,
} from 'tuki:native-streams-probe/ops';

globalThis.nativeStreams = {
    chunks: (chunks) => createNativeReadableStream(chunkSource(chunks)),
    delayed: (chunks) => createNativeReadableStream(delayedSource(chunks)),
    failing: () => createNativeReadableStream(failingSource()),
    sink: (delayed) => createNativeWritableStream(recordingSink(delayed)),
};
