import fs from 'node:fs/promises';
import { packageName } from '../lib/manifest.mjs';

export const runtimeFiles = [
  'README.md', 'bin/cf.mjs', 'lib/archive.mjs', 'lib/download.mjs', 'lib/macos.mjs', 'lib/manifest.mjs'
];

export async function candidatePackage(version) {
  const pkg = JSON.parse(await fs.readFile(new URL('../package.json', import.meta.url)));
  if (pkg.name !== packageName || pkg.private !== true || pkg.bin?.cf !== 'bin/cf.mjs' ||
      Object.keys(pkg).some(key => /dependencies|bundled/i.test(key))) {
    throw new Error('Unexpected package template.');
  }
  delete pkg.scripts;
  delete pkg.private;
  pkg.publishConfig = { access: 'public', registry: 'https://registry.npmjs.org/' };
  pkg.version = version;
  return pkg;
}
