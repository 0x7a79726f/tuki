// Exposes the native object URL store and blob contents to the test scripts.
import { blobHandle } from 'tuki:blob/private';
import { hasObjectUrl, watchBlob } from 'tuki:blob-probe/ops';

globalThis.blobProbe = {
    hasObjectUrl,
    watch: (blob) => watchBlob(blobHandle(blob)),
};
