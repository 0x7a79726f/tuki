// Public built-ins cannot import the lazy loader.
import { lazyModule } from 'tuki:core/lazy';

export const loader = lazyModule;
