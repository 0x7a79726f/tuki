import { isCryptoKey } from 'tuki:crypto/interfaces';
import { registerCryptoKeyBrand } from 'tuki:node/util-brands';
registerCryptoKeyBrand(isCryptoKey);
