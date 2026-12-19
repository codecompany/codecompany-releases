import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';

export const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
export const macExecutable = 'cf.app/Contents/MacOS/cf';
export const resources = [
  'cf.app/Contents/Info.plist',
  'cf.app/Contents/_CodeSignature/CodeResources',
  'cf.app/Contents/CodeResources'
];
export const resourceLimit = 1024 * 1024;
export const resourceDigest = files => sha256(files.map(sha256).join(''));

// Never extract archive-controlled paths to disk. Read only this fixed layout.
export function extractArchive(archive, platform) {
  const tar = process.platform === 'darwin' ? '/usr/bin/tar' : 'tar';
  const options = {
    maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'], timeout: 60_000,
    env: { PATH: '/usr/bin:/bin', LC_ALL: 'C' }
  };
  const metadata = { ...options, encoding: 'utf8', maxBuffer: resourceLimit };
  const names = platform === 'darwin' ? [macExecutable, ...resources] : ['cf'];
  const listing = execFileSync(tar, ['-tzf', archive], metadata);
  if (listing !== names.join('\n') + '\n') throw new Error('Unexpected release archive layout.');
  const details = execFileSync(tar, ['-tvzf', archive], metadata).trimEnd().split('\n');
  if (details.length !== names.length || details.some(line => line[0] !== '-') || details[0][3] !== 'x') {
    throw new Error('Expected a regular executable and regular resources.');
  }
  const [binary, ...files] = names.map((name, i) => execFileSync(tar, ['-xOzf', archive, name],
    i ? { ...options, maxBuffer: resourceLimit } : options));
  if (!binary.length || files.some(file => !file.length)) throw new Error('Archive contains an empty file.');
  return { binary, files };
}
