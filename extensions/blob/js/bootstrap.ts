import { defineGlobal } from 'tuki:core/bootstrap';
import { Blob, File } from 'tuki:blob/interfaces';

defineGlobal('Blob', Blob);
defineGlobal('File', File);
