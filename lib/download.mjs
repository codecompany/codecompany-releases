import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { extractBinary, sha256 } from './archive.mjs';
import { repository, selectArchive, validateManifest } from './manifest.mjs';

const hosts = new Set(['github.com', 'release-assets.githubusercontent.com', 'objects.githubusercontent.com']);

async function download(version, entry, fetchAsset) {
  let url = new URL(`https://github.com/${repository}/releases/download/v${version}/${entry.name}`);
  const signal = AbortSignal.timeout(15 * 60_000);
  for (let hop = 0; hop <= 5; hop++) {
    const response = await fetchAsset(url, { redirect: 'manual', signal, headers: { 'Accept-Encoding': 'identity' } });
    if (response.status === 200 && response.body) {
      const length = response.headers.get('content-length');
      if (length !== null && length !== String(entry.size)) {
        await response.body.cancel();
        throw new Error('Release archive size mismatch.');
      }
      const chunks = [];
      let total = 0;
      for await (const chunk of response.body) {
        total += chunk.length;
        if (total > entry.size) throw new Error('Release archive exceeds its approved size.');
        chunks.push(chunk);
      }
      const bytes = Buffer.concat(chunks);
      if (total !== entry.size || sha256(bytes) !== entry.sha256) throw new Error('Release archive checksum mismatch.');
      return bytes;
    }
    await response.body?.cancel();
    if (![301, 302, 303, 307, 308].includes(response.status)) throw new Error(`Release download failed (HTTP ${response.status}).`);
    const location = response.headers.get('location');
    if (!location) throw new Error('Release redirect has no location.');
    url = new URL(location, url);
    if (url.protocol !== 'https:' || url.port || url.username || url.password || !hosts.has(url.hostname)) {
      throw new Error('Unexpected release download host.');
    }
  }
  throw new Error('Too many release redirects.');
}

async function validCached(file, entry) {
  try {
    const stat = await fs.lstat(file);
    if (!stat.isFile() || stat.size !== entry.binarySize) return false;
    return sha256(await fs.readFile(file)) === entry.binarySha256;
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

export async function getBinary(manifest, version, {
  platform = process.platform, arch = process.arch, fetchAsset = fetch,
  cacheRoot = process.env.XDG_CACHE_HOME && path.isAbsolute(process.env.XDG_CACHE_HOME)
    ? process.env.XDG_CACHE_HOME : path.join(os.homedir(), '.cache')
} = {}) {
  validateManifest(manifest, version);
  const entry = selectArchive(manifest, platform, arch);
  const directory = path.join(cacheRoot, 'codefoundry', 'cli', entry.binarySha256);
  const result = path.join(directory, 'cf');
  await fs.mkdir(directory, { recursive: true, mode: 0o700 });
  if (await validCached(result, entry)) {
    await fs.chmod(result, 0o700);
    return result;
  }
  const staging = await fs.mkdtemp(path.join(directory, '.download-'));
  try {
    const archive = path.join(staging, entry.name);
    await fs.writeFile(archive, await download(version, entry, fetchAsset), { flag: 'wx', mode: 0o600 });
    const binary = extractBinary(archive);
    if (binary.length !== entry.binarySize || sha256(binary) !== entry.binarySha256) throw new Error('Executable checksum mismatch.');
    const file = path.join(staging, 'cf');
    await fs.writeFile(file, binary, { flag: 'wx', mode: 0o700 });
    await fs.rename(file, result);
    return result;
  } finally {
    await fs.rm(staging, { recursive: true, force: true });
  }
}
