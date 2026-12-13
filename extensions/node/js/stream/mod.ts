import { primordials } from 'tuki:core/primordials';
import { Stream, Readable, Writable, Duplex, Transform, PassThrough,
    addAbortSignal, getDefaultHighWaterMark, setDefaultHighWaterMark,
    isReadable, isWritable, isErrored, isDestroyed } from 'tuki:node-stream/core';
import { finished, pipeline } from 'tuki:node-stream/utilities';
import promises from 'node:stream/promises';

export { Stream, Readable, Writable, Duplex, Transform, PassThrough,
    addAbortSignal, getDefaultHighWaterMark, setDefaultHighWaterMark,
    isReadable, isWritable, isErrored, isDestroyed, finished, pipeline, promises };
export default primordials.ObjectAssign(Stream, {
    Stream, Readable, Writable, Duplex, Transform, PassThrough,
    addAbortSignal, getDefaultHighWaterMark, setDefaultHighWaterMark,
    isReadable, isWritable, isErrored, isDestroyed, finished, pipeline, promises,
});
