import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getBinary } from '../lib/download.mjs';
import { sha256 } from '../lib/archive.mjs';
import { archiveName, targets, validateManifest, versionFromTag } from '../lib/manifest.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));

async function fixture(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cf-distribution-test-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const assets = path.join(dir, 'assets');
  await fs.mkdir(assets);
  const binary = Buffer.from('#!/bin/sh\nprintf "native:%s\\n" "$*"\nexit 7\n');
  await fs.writeFile(path.join(dir, 'cf'), binary, { mode: 0o755 });
  const archives = [];
  for (const [platform, arch, nativeArch] of targets) {
    const name = archiveName('0.4.0', platform, nativeArch);
    execFileSync('tar', ['-czf', path.join(assets, name), '-C', dir, 'cf']);
    const bytes = await fs.readFile(path.join(assets, name));
    archives.push({ platform, arch, name, size: bytes.length, sha256: sha256(bytes), binarySize: binary.length, binarySha256: sha256(binary) });
  }
  const sums = Buffer.from(archives.map(entry => `${entry.sha256}  ${entry.name}\n`).join(''));
  await fs.writeFile(path.join(assets, 'SHA256SUMS'), sums);
  return { dir, assets, binary, sums, manifest: { schemaVersion: 1, version: '0.4.0', checksumsSha256: sha256(sums), archives } };
}

test('version and manifest reject malformed or duplicate targets', async t => {
  const { manifest } = await fixture(t);
  assert.deepEqual(manifest.archives.map(entry => entry.name), [
    'cf_0.4.0_darwin_amd64.tar.gz', 'cf_0.4.0_darwin_arm64.tar.gz',
    'cf_0.4.0_linux_amd64.tar.gz', 'cf_0.4.0_linux_arm64.tar.gz'
  ]);
  assert.equal(versionFromTag('v1.2.3-rc.1'), '1.2.3-rc.1');
  for (const tag of ['1.2.3', 'v01.2.3', 'v1.2.3-rc.01', 'v1.2.3+build', 'v1.2.3/evil']) {
    assert.throws(() => versionFromTag(tag));
  }
  assert.equal(validateManifest(manifest, '0.4.0'), manifest);
  const duplicate = structuredClone(manifest);
  duplicate.archives[1] = duplicate.archives[0];
  assert.throws(() => validateManifest(duplicate, '0.4.0'));
});

test('verified download is cached, corruption is replaced, and offline cache works', async t => {
  const { dir, assets, manifest, binary } = await fixture(t);
  const entry = manifest.archives[0];
  const archive = await fs.readFile(path.join(assets, entry.name));
  let calls = 0;
  const options = { platform: entry.platform, arch: entry.arch, cacheRoot: path.join(dir, 'cache'),
    fetchAsset: async () => { calls++; return new Response(archive); } };
  const result = await getBinary(manifest, '0.4.0', options);
  assert.deepEqual(await fs.readFile(result), binary);
  assert.equal(await getBinary(manifest, '0.4.0', { ...options, fetchAsset: () => { throw Error('offline'); } }), result);
  assert.equal(calls, 1);
  await fs.writeFile(result, 'corrupted');
  assert.equal(await getBinary(manifest, '0.4.0', options), result);
  assert.deepEqual(await fs.readFile(result), binary);
  assert.equal(calls, 2);
});

test('download rejects bad archives, unsupported targets and untrusted redirects', async t => {
  const { dir, assets, manifest } = await fixture(t);
  const entry = manifest.archives[0];
  const options = { platform: entry.platform, arch: entry.arch, cacheRoot: path.join(dir, 'cache') };
  await assert.rejects(getBinary(manifest, '0.4.0', { ...options, fetchAsset: async () => new Response(Buffer.alloc(entry.size)) }), /checksum/);
  await assert.rejects(getBinary(manifest, '0.4.0', { ...options, fetchAsset: async () =>
    new Response(null, { status: 302, headers: { location: 'https://example.com/archive' } }) }), /Unexpected release download host/);
  await assert.rejects(getBinary(manifest, '0.4.0', { ...options, platform: 'win32' }), /Unsupported platform/);
  const incorrectBinary = structuredClone(manifest);
  incorrectBinary.archives[0].binarySha256 = '0'.repeat(64);
  const archive = await fs.readFile(path.join(assets, entry.name));
  await assert.rejects(getBinary(incorrectBinary, '0.4.0', { ...options, fetchAsset: async () => new Response(archive) }), /Executable checksum mismatch/);
});

test('candidate requires approved checksums and launcher forwards arguments and status offline', async t => {
  const { dir, assets, sums, manifest, binary } = await fixture(t);
  const stage = path.join(dir, 'stage');
  const prepare = [path.join(root, 'scripts/prepare-candidate.mjs'), 'v0.4.0', sha256(sums), assets, stage];
  execFileSync(process.execPath, prepare);
  const pkg = JSON.parse(await fs.readFile(path.join(stage, 'package.json')));
  assert.equal(pkg.name, '@codefoundry/cli');
  assert.equal(pkg.private, undefined);
  assert.equal(pkg.version, '0.4.0');
  const tarballName = execFileSync('npm', ['pack', stage, '--pack-destination', dir, '--ignore-scripts', '--offline'], {
    encoding: 'utf8', env: { ...process.env, npm_config_offline: 'true' }
  }).trim();
  const verify = [path.join(root, 'scripts/verify-package.mjs'), 'v0.4.0', sha256(sums), path.join(dir, tarballName)];
  assert.match(execFileSync(process.execPath, verify, { encoding: 'utf8' }), /^sha512-/);
  assert.notEqual(spawnSync(process.execPath, [verify[0], verify[1], '0'.repeat(64), verify[3]]).status, 0);
  const consumer = path.join(dir, 'consumer');
  execFileSync('npm', ['install', '--prefix', consumer, '--no-save', '--ignore-scripts', '--no-audit', '--no-fund',
    '--offline', path.join(dir, tarballName)], { env: { ...process.env, npm_config_offline: 'true' } });
  const options = { cwd: root, encoding: 'utf8' };
  const bad = spawnSync(process.execPath, [prepare[0], 'v0.4.0', '0'.repeat(64), assets, path.join(dir, 'bad')], options);
  assert.notEqual(bad.status, 0);
  assert.match(bad.stderr, /explicitly approved digest/);

  const current = manifest.archives.find(entry => entry.platform === process.platform && entry.arch === process.arch);
  if (!current) return;
  const cache = path.join(dir, 'offline-cache');
  const cached = path.join(cache, 'codefoundry', 'cli', current.binarySha256);
  await fs.mkdir(cached, { recursive: true });
  await fs.writeFile(path.join(cached, 'cf'), binary, { mode: 0o700 });
  const result = spawnSync(path.join(consumer, 'node_modules/.bin/cf'), ['hello', 'two words'], {
    ...options, env: { ...process.env, XDG_CACHE_HOME: cache }
  });
  assert.equal(result.status, 7);
  assert.equal(result.stdout, 'native:hello two words\n');
});

test('candidate rejects altered archives, unexpected checksum entries and archive layout', async t => {
  const { dir, assets, sums } = await fixture(t);
  const prepare = (digest, stage) => spawnSync(process.execPath,
    [path.join(root, 'scripts/prepare-candidate.mjs'), 'v0.4.0', digest, assets, path.join(dir, stage)], { encoding: 'utf8' });
  const extra = Buffer.concat([sums, Buffer.from(`${'0'.repeat(64)}  extra.tar.gz\n`)]);
  await fs.writeFile(path.join(assets, 'SHA256SUMS'), extra);
  assert.match(prepare(sha256(extra), 'extra').stderr, /Unexpected/);
  await fs.writeFile(path.join(assets, 'SHA256SUMS'), sums);
  const first = archiveName('0.4.0', 'darwin', 'amd64');
  await fs.writeFile(path.join(assets, first), 'tampered');
  assert.match(prepare(sha256(sums), 'tampered').stderr, /Checksum mismatch/);
  await fs.writeFile(path.join(dir, 'other'), 'unexpected');
  execFileSync('tar', ['-czf', path.join(assets, first), '-C', dir, 'cf', 'other']);
  const altered = (await fs.readFile(path.join(assets, first)));
  const updated = Buffer.from(sums.toString().replace(/^[a-f0-9]{64}/, sha256(altered)));
  await fs.writeFile(path.join(assets, 'SHA256SUMS'), updated);
  assert.match(prepare(sha256(updated), 'layout').stderr, /exactly one root entry/);
});
