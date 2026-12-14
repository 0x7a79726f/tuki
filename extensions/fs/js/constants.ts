// node:constants, deprecated in Node (DEP0008) but still required by packages such as
// graceful-fs. Node merges the os, fs and crypto constants into one frozen object. Tuki
// has no crypto.constants yet, so those keys are absent.

import os from 'node:os';
import { constants as fsConstants } from 'tuki:fs/helpers';
import { primordials } from 'tuki:core/primordials';

const { ObjectAssign, ObjectFreeze } = primordials;

const { dlopen, errno, priority, signals } = os.constants;

const constants = ObjectFreeze(ObjectAssign({}, dlopen, errno, priority, signals, fsConstants));

export default constants;
