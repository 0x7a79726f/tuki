import { primordials } from 'tuki:core/primordials';
import { bufferFrom } from 'tuki:node/buffer';
import { Blob } from 'tuki:blob/private';
import { TextDecoder } from 'node:util';
import { isReadableStream } from 'tuki:streams/private';

const { ArrayPrototypePush, JSONParse } = primordials;

async function* chunks(stream) {
    if (isReadableStream(stream)) {
        const reader = stream.getReader();
        let complete = false;
        try {
            while (true) {
                const item = await reader.read();
                if (item.done) {
                    complete = true;
                    return;
                }
                yield item.value;
            }
        } finally {
            try {
                if (!complete) await reader.cancel();
            } finally {
                reader.releaseLock();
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
    return (await blob(stream)).arrayBuffer();
}
export async function buffer(stream) {
    return bufferFrom(await arrayBuffer(stream));
}
export async function text(stream): Promise<string> {
    const decoder = new TextDecoder();
    let result = '';
    for await (const chunk of chunks(stream)) {
        if (typeof chunk === 'string') result += chunk;
        else result += decoder.decode(chunk, { stream: true });
    }
    return result + decoder.decode();
}
export async function json(stream) {
    return JSONParse(await text(stream));
}

export default { blob, arrayBuffer, buffer, text, json };
