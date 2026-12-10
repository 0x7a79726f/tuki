import { TextEncoder, TextDecoder, atob, btoa } from 'tuki:encoding/mod';
import { defineGlobal } from 'tuki:core/bootstrap';

defineGlobal('TextEncoder', TextEncoder);
defineGlobal('TextDecoder', TextDecoder);
defineGlobal('atob', atob);
defineGlobal('btoa', btoa);
