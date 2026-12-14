import { primordials } from 'tuki:core/primordials';
import { invalidArgType, validateBoolean } from 'tuki:node/errors';
import {
    ByteLengthQueuingStrategy,
    CountQueuingStrategy,
    ReadableByteStreamController,
    ReadableStream,
    ReadableStreamBYOBReader,
    ReadableStreamBYOBRequest,
    ReadableStreamDefaultController,
    ReadableStreamDefaultReader,
    TransformStream,
    TransformStreamDefaultController,
    WritableStream,
    WritableStreamDefaultController,
    WritableStreamDefaultWriter,
} from 'tuki:streams/interfaces';
import { isReadableStream, teeReadableStream } from 'tuki:streams/private';
import { TextDecoderStream, TextEncoderStream } from 'tuki:encoding-streams/bootstrap';
import { CompressionStream, DecompressionStream } from 'tuki:node-stream/compression';

const { ObjectDefineProperty } = primordials;

export function ReadableStreamTee(
    stream: unknown,
    cloneForBranch2 = false,
): [ReadableStream, ReadableStream] {
    if (!isReadableStream(stream)) {
        throw invalidArgType('stream', 'an instance of ReadableStream', stream);
    }

    validateBoolean(cloneForBranch2, 'cloneForBranch2');

    return teeReadableStream(stream, cloneForBranch2);
}

// Node reports a length of 1 because the second parameter has a default.
ObjectDefineProperty(ReadableStreamTee, 'length', { value: 1 });

export {
    ReadableStream,
    ReadableStreamDefaultReader,
    ReadableStreamBYOBReader,
    ReadableStreamBYOBRequest,
    ReadableByteStreamController,
    ReadableStreamDefaultController,
    TransformStream,
    TransformStreamDefaultController,
    WritableStream,
    WritableStreamDefaultWriter,
    WritableStreamDefaultController,
    ByteLengthQueuingStrategy,
    CountQueuingStrategy,
    TextEncoderStream,
    TextDecoderStream,
    CompressionStream,
    DecompressionStream,
};

export default {
    ReadableStream,
    ReadableStreamTee,
    ReadableStreamDefaultReader,
    ReadableStreamBYOBReader,
    ReadableStreamBYOBRequest,
    ReadableByteStreamController,
    ReadableStreamDefaultController,
    TransformStream,
    TransformStreamDefaultController,
    WritableStream,
    WritableStreamDefaultWriter,
    WritableStreamDefaultController,
    ByteLengthQueuingStrategy,
    CountQueuingStrategy,
    TextEncoderStream,
    TextDecoderStream,
    CompressionStream,
    DecompressionStream,
};
