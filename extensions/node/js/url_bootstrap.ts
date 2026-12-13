import { defineGlobal } from 'tuki:core/bootstrap';
import { enableNodeConstructor } from 'tuki:url/pattern';
import { lazyModule } from 'tuki:core/lazy';
import { enableNodeCompatibility, setCallbackError } from 'tuki:url/config';

enableNodeCompatibility();

defineGlobal('URLPattern', enableNodeConstructor());

const loadErrors = lazyModule<typeof import('tuki:node/errors')>('tuki:node/errors');

setCallbackError((value) => loadErrors().invalidArgType('callback', 'of type function', value));
