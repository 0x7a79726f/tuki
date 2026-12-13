import { defineGlobal } from 'tuki:core/bootstrap';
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

defineGlobal('ReadableStream', ReadableStream);
defineGlobal('ReadableStreamDefaultReader', ReadableStreamDefaultReader);
defineGlobal('ReadableStreamBYOBReader', ReadableStreamBYOBReader);
defineGlobal('ReadableStreamBYOBRequest', ReadableStreamBYOBRequest);
defineGlobal('ReadableStreamDefaultController', ReadableStreamDefaultController);
defineGlobal('ReadableByteStreamController', ReadableByteStreamController);
defineGlobal('WritableStream', WritableStream);
defineGlobal('WritableStreamDefaultWriter', WritableStreamDefaultWriter);
defineGlobal('WritableStreamDefaultController', WritableStreamDefaultController);
defineGlobal('TransformStream', TransformStream);
defineGlobal('TransformStreamDefaultController', TransformStreamDefaultController);
defineGlobal('ByteLengthQueuingStrategy', ByteLengthQueuingStrategy);
defineGlobal('CountQueuingStrategy', CountQueuingStrategy);
