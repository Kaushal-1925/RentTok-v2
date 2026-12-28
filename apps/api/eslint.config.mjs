import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createBaseConfig } from '@rentok/config/eslint.config.base.mjs';

export default createBaseConfig({ tsconfigRootDir: dirname(fileURLToPath(import.meta.url)) });
