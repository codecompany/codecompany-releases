import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { macExecutable, resourceDigest, resources, sha256 } from '../lib/archive.mjs';
import { archiveName, targets } from '../lib/manifest.mjs';

export const root = fileURLToPath(new URL('../', import.meta.url));
export const team = 'TESTONLY00';

// Only a header. It cannot run and must never count as a successful native test.
export function header(arch) {
  const bytes = Buffer.alloc(32);
  bytes.writeUInt32LE(0xfeedfacf);
  bytes.writeUInt32LE(arch === 'x64' ? 0x01000007 : 0x0100000c, 4);
  bytes.writeUInt32LE(2, 12);
  return bytes;
}

export const fixtureResources = resources.map(name => Buffer.from('fixture ' + name));

export async function fixture(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cf-distribution-test-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const assets = path.join(dir, 'assets');
  await fs.mkdir(assets);
  const binary = Buffer.from('#!/bin/sh\nprintf "native:%s\\n" "$*"\nexit 7\n');
  const archives = [];
  for (const [platform, arch, nativeArch] of targets) {
    const name = archiveName('0.4.0', platform, nativeArch);
    const content = platform === 'darwin' ? header(arch) : binary;
    const names = platform === 'darwin' ? [macExecutable, ...resources] : ['cf'];
    for (const [index, member] of names.entries()) {
      const target = path.join(dir, member);
      await fs.mkdir(path.dirname(target), { recursive: true });
      await fs.writeFile(target, index ? fixtureResources[index - 1] : content, { mode: index ? 0o644 : 0o755 });
    }
    execFileSync('tar', ['-czf', path.join(assets, name), '-C', dir, ...names]);
    const bytes = await fs.readFile(path.join(assets, name));
    archives.push({
      platform, arch, name, size: bytes.length, sha256: sha256(bytes),
      binarySize: content.length, binarySha256: sha256(content),
      ...(platform === 'darwin' && { resourcesSha256: resourceDigest(fixtureResources) })
    });
  }
  const sums = Buffer.from(archives.map(entry => `${entry.sha256}  ${entry.name}\n`).join(''));
  await fs.writeFile(path.join(assets, 'SHA256SUMS'), sums);
  const manifest = {
    schemaVersion: 3, version: '0.4.0', appleTeamId: team, checksums: sums.toString(), checksumsSha256: sha256(sums), archives
  };
  return { dir, assets, binary, sums, manifest };
}

export function offlineEnv(dir) {
  return {
    HOME: dir, PATH: path.dirname(process.execPath) + ':/usr/bin:/bin:/usr/sbin:/sbin',
    NPM_CONFIG_OFFLINE: 'true', NPM_CONFIG_UPDATE_NOTIFIER: 'false',
    NPM_CONFIG_USERCONFIG: path.join(dir, 'user.npmrc'), NPM_CONFIG_GLOBALCONFIG: path.join(dir, 'global.npmrc'),
    NODE_OPTIONS: '--import=' + new URL('offline.mjs', import.meta.url).href
  };
}
