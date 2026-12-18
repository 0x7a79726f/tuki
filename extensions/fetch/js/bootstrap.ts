import { lazyModule } from 'tuki:core/lazy';
import { primordials } from 'tuki:core/primordials';
import { defineGlobal } from 'tuki:core/bootstrap';
import { Headers } from 'tuki:fetch/headers';
import { FormData, Request, Response } from 'tuki:fetch/interfaces';
import { EventSource } from 'tuki:fetch/event_source';

defineGlobal('Headers', Headers);
defineGlobal('FormData', FormData);
defineGlobal('Request', Request);
defineGlobal('Response', Response);
defineGlobal('EventSource', EventSource);

const loadHttp = lazyModule<typeof import('tuki:fetch/http')>('tuki:fetch/http');

async function fetch(input: unknown, init: unknown = undefined): Promise<Response> {
    if (arguments.length === 0) throw new primordials.TypeError('fetch requires an input');
    return loadHttp().fetchRequest(input, init);
}

defineGlobal('fetch', fetch);
