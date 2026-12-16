// Writes a .gz next to every built script and stylesheet, which Nginx serves
// as-is (gzip_static): smaller than compressing on the fly, and no CPU per request.
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { gzip } from 'node:zlib';

const dir = fileURLToPath(new URL('../dist/assets', import.meta.url));
const files = (await readdir(dir)).filter((f) => /\.(js|css)$/.test(f));
await Promise.all(
  files.map(async (f) => {
    const gz = await promisify(gzip)(await readFile(join(dir, f)), { level: 9 });
    await writeFile(join(dir, `${f}.gz`), gz);
  }),
);
