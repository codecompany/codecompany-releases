import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { extractArchive, macExecutable, resourceDigest, resourceLimit, resources, sha256 } from './archive.mjs';
import { repository, selectArchive, validateManifest } from './manifest.mjs';
import {
  checkMachO, propagateQuarantine, quarantineArchive, verifyMacExecution
} from './macos.mjs';

const hosts = new Set(['github.com', 'release-assets.githubusercontent.com', 'objects.githubusercontent.com']);

async function download(source, entry, fetchAsset) {
  let url = new URL(source);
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
    if (![301, 302, 303, 307, 308].includes(response.status)) {
      throw new Error(`Release download failed (HTTP ${response.status}).`);
    }
    const location = response.headers.get('location');
    if (!location) throw new Error('Release redirect has no location.');
    url = new URL(location, url);
    if (url.protocol !== 'https:' || url.port || url.username || url.password || !hosts.has(url.hostname)) {
      throw new Error('Unexpected release download host.');
    }
  }
  throw new Error('Too many release redirects.');
}

async function present(file) {
  try {
    await fs.lstat(file);
    return true;
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

function checkOwner(stat) {
  if (stat.uid !== process.getuid() || (stat.mode & 0o022)) throw new Error('Unsafe cache permissions.');
}

async function checkedFile(file) {
  const stat = await fs.lstat(file);
  checkOwner(stat);
  if (!stat.isFile() || stat.nlink !== 1) throw new Error('Unsafe cached file.');
  return stat;
}

async function checkBundle(directory, entry, team, marker) {
  const bundle = path.join(directory, 'cf.app');
  for (const name of ['cf.app', 'cf.app/Contents', 'cf.app/Contents/MacOS', 'cf.app/Contents/_CodeSignature']) {
    const stat = await fs.lstat(path.join(directory, name));
    checkOwner(stat);
    if (!stat.isDirectory()) throw new Error('Unsafe cached application directory.');
  }
  const binary = path.join(directory, macExecutable);
  const info = await checkedFile(binary);
  if (info.size !== entry.binarySize || !(info.mode & 0o100)) throw new Error('Invalid macOS cache.');
  const bytes = await fs.readFile(binary);
  if (sha256(bytes) !== entry.binarySha256) throw new Error('Invalid macOS cache checksum.');
  checkMachO(bytes, entry.arch);
  const files = [];
  for (const name of resources) {
    const file = path.join(directory, name);
    if ((await checkedFile(file)).size > resourceLimit) throw new Error('Invalid macOS resource size.');
    files.push(await fs.readFile(file));
  }
  if (resourceDigest(files) !== entry.resourcesSha256) throw new Error('Invalid macOS resources.');
  verifyMacExecution(bundle, team, marker);
  return binary;
}

async function installBundle(directory, staging, archive, entry, team, marker, binary, files) {
  if (resourceDigest(files) !== entry.resourcesSha256) throw new Error('Bundle resource checksum mismatch.');
  checkMachO(binary, entry.arch);
  const bundle = path.join(staging, 'cf.app');
  const destination = path.join(directory, 'cf.app');
  for (const [i, name] of [macExecutable, ...resources].entries()) {
    const file = path.join(staging, name);
    await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
    await fs.writeFile(file, i ? files[i - 1] : binary, { flag: 'wx', mode: 0o600 });
    propagateQuarantine(archive, file, marker);
  }
  propagateQuarantine(archive, bundle, marker);
  await fs.chmod(path.join(staging, macExecutable), 0o700);
  // A single rename places the complete signed bundle. Readers independently
  // verify the final path before use. A populated cache cannot be overwritten.
  await fs.rename(bundle, destination);
  try {
    return await checkBundle(directory, entry, team, marker);
  } catch (error) {
    await fs.rm(destination, { recursive: true });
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
  const mac = platform === 'darwin';
  const result = path.join(directory, mac ? 'cf.app' : 'cf');
  await fs.mkdir(directory, { recursive: true, mode: 0o700 });
  if (await present(result)) {
    if (mac) return checkBundle(directory, entry, manifest.appleTeamId);
    const info = await checkedFile(result);
    if (info.size === entry.binarySize && sha256(await fs.readFile(result)) === entry.binarySha256) {
      await fs.chmod(result, 0o700);
      return result;
    }
  }
  const source = `https://github.com/${repository}/releases/download/v${version}/${entry.name}`;
  const staging = await fs.mkdtemp(path.join(directory, '.download-'));
  try {
    const archive = path.join(staging, entry.name);
    await fs.writeFile(archive, await download(source, entry, fetchAsset), { flag: 'wx', mode: 0o600 });
    const marker = mac ? quarantineArchive(archive, source) : undefined;
    const { binary, files } = extractArchive(archive, platform);
    if (binary.length !== entry.binarySize || sha256(binary) !== entry.binarySha256) {
      throw new Error('Executable checksum mismatch.');
    }
    if (mac) {
      return await installBundle(directory, staging, archive, entry, manifest.appleTeamId, marker, binary, files);
    }
    const file = path.join(staging, 'cf');
    await fs.writeFile(file, binary, { flag: 'wx', mode: 0o700 });
    await fs.rename(file, result);
    return result;
  } finally {
    await fs.rm(staging, { recursive: true, force: true });
  }
}
