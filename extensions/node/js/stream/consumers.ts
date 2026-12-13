import { primordials } from 'tuki:core/primordials';
import { bufferFrom } from 'tuki:node/buffer';
import { Blob, readBlobBytes } from 'tuki:blob/private';
import { TextDecoder, decodeWith } from 'tuki:encoding/mod';
import { byteView } from 'tuki:encoding/bytes';
import {
    isReadableStream,
    acquireDefaultReader,
    readDefaultReader,
    cancelDefaultReader,
    releaseDefaultReader,
} from 'tuki:streams/private';

const { ArrayPrototypePush, JSONParse, TypedArrayBuffer, Uint8Array } = primordials;

async function* chunks(stream) {
    if (isReadableStream(stream)) {
        const reader = acquireDefaultReader(stream);
        let complete = false;
        try {
            while (true) {
                const item = await readDefaultReader(reader);
                if (item.done) {
                    complete = true;
                    return;
                }
                yield item.value;
            }
        } finally {
            try {
                if (!complete) await cancelDefaultReader(reader);
            } finally {
                releaseDefaultReader(reader);
            }
        }
    } else {
        for await (const chunk of stream) yield chunk;
    }
}

export async function blob(stream): Promise<Blob> {
    const parts = [];
    for await (const chunk of chunks(stream)) ArrayPrototypePush(parts, chunk);
    return new Blob(parts);
}
export async function arrayBuffer(stream): Promise<ArrayBuffer> {
    return TypedArrayBuffer(readBlobBytes(await blob(stream)));
}
export async function buffer(stream) {
    return bufferFrom(await arrayBuffer(stream));
}
export async function text(stream): Promise<string> {
    const decoder = new TextDecoder();
    let result = '';
    for await (const chunk of chunks(stream)) {
        if (typeof chunk === 'string') result += chunk;
        else result += decodeWith(decoder, byteView(chunk, true), true);
    }
    return result + decodeWith(decoder, new Uint8Array(0), false);
}
export async function json(stream) {
    return JSONParse(await text(stream));
}

export default { blob, arrayBuffer, buffer, text, json };
