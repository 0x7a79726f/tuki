import { defineGlobal } from 'tuki:core/bootstrap';
import { URL, URLSearchParams } from 'tuki:url/interfaces';
import { URLPattern } from 'tuki:url/pattern';

defineGlobal('URL', URL);
defineGlobal('URLSearchParams', URLSearchParams);
defineGlobal('URLPattern', URLPattern);
