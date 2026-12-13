import { defineGlobal } from 'tuki:core/bootstrap';
import { Headers } from 'tuki:fetch/headers';
import { FormData, Request, Response } from 'tuki:fetch/interfaces';

defineGlobal('Headers', Headers);
defineGlobal('FormData', FormData);
defineGlobal('Request', Request);
defineGlobal('Response', Response);
