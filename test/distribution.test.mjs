import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getBinary } from '../lib/download.mjs';
import { extractArchive, macExecutable, resources, sha256 } from '../lib/archive.mjs';
import { approvedArchives, archiveName, validateManifest, versionFromTag } from '../lib/manifest.mjs';
import { fixture, fixtureResources, header, offlineEnv, root, team } from '../fixtures/archives.mjs';
import { verifyPackage } from '../scripts/verify-package.mjs';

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
  for (const appleTeamId of [null, undefined, 'a'.repeat(10), 'X" or true', ['TESTONLY00']]) {
    assert.throws(() => validateManifest({ ...manifest, appleTeamId }, manifest.version), /Team ID/);
  }
  for (const change of [{ schemaVersion: 1 }, { schemaVersion: 2 }, { archives: [] }, { checksums: 'changed' }, { version: '0.5.0' }]) {
    assert.throws(() => validateManifest({ ...manifest, ...change }, manifest.version));
  }
  for (const change of [{ sha256: '0'.repeat(64) }, { binarySha256: [manifest.archives[0].binarySha256] },
    { resourcesSha256: null }, { size: 0 }, { size: 201 * 1024 * 1024 }, { binarySize: 257 * 1024 * 1024 }, { name: '../cf' }]) {
    const altered = structuredClone(manifest);
    Object.assign(altered.archives[0], change);
    assert.throws(() => validateManifest(altered, manifest.version));
  }
  const incomplete = manifest.checksums.split('\n')[0];
  assert.throws(() => approvedArchives('0.4.0', incomplete, sha256(incomplete)), /missing/);
  assert.throws(() => validateManifest(manifest, null));
});

test('verified download is cached, corruption is replaced, and offline cache works', async t => {
  const { dir, assets, manifest, binary } = await fixture(t);
  const entry = manifest.archives[2];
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
  await fs.unlink(result);
  await fs.symlink(path.join(dir, 'cf'), result);
  await assert.rejects(getBinary(manifest, '0.4.0', options), /Unsafe/);
});

test('download rejects bad archives, unsupported targets and untrusted redirects', async t => {
  const { dir, assets, manifest } = await fixture(t);
  const entry = manifest.archives[2];
  const options = { platform: entry.platform, arch: entry.arch, cacheRoot: path.join(dir, 'cache') };
  await assert.rejects(getBinary(manifest, '0.4.0', { ...options, fetchAsset: async () => new Response(Buffer.alloc(entry.size)) }), /checksum/);
  await assert.rejects(getBinary(manifest, '0.4.0', { ...options, fetchAsset: async () =>
    new Response(null, { status: 302, headers: { location: 'https://example.com/archive' } }) }), /Unexpected release download host/);
  await assert.rejects(getBinary(manifest, '0.4.0', { ...options, platform: 'win32' }), /Unsupported platform/);
  const incorrectBinary = structuredClone(manifest);
  incorrectBinary.archives[2].binarySha256 = '0'.repeat(64);
  const archive = await fs.readFile(path.join(assets, entry.name));
  await assert.rejects(getBinary(incorrectBinary, '0.4.0', { ...options, fetchAsset: async () => new Response(archive) }), /Executable checksum mismatch/);
});

test('only the staged release is publishable and installs offline', async t => {
  const { dir, assets, sums, manifest, binary } = await fixture(t);
  const stage = path.join(dir, 'stage');
  const prepare = [path.join(root, 'scripts/prepare-candidate.mjs'), 'v0.4.0', sha256(sums), team, assets, stage];
  execFileSync(process.execPath, prepare);
  const pkg = JSON.parse(await fs.readFile(path.join(stage, 'package.json')));
  assert.equal(pkg.name, '@code-company/cf');
  assert.equal(pkg.private, undefined);
  assert.equal(JSON.parse(await fs.readFile(path.join(root, 'package.json'))).private, true);
  assert.deepEqual(pkg.publishConfig, { access: 'public', registry: 'https://registry.npmjs.org/' });
  assert.equal(pkg.scripts, undefined);
  assert.equal(pkg.version, '0.4.0');
  const options = { cwd: dir, encoding: 'utf8', env: offlineEnv(dir) };
  const pack = () => path.join(dir, execFileSync('npm', ['pack', stage, '--silent', '--pack-destination', dir,
    '--ignore-scripts', '--offline'], options).trim());
  const tarball = pack();
  const verify = [path.join(root, 'scripts/verify-package.mjs'), 'v0.4.0', sha256(sums), team, tarball];
  assert.match(execFileSync(process.execPath, verify, { encoding: 'utf8' }), /^sha512-/);
  assert.deepEqual(await verifyPackage('v0.4.0', sha256(sums), team, tarball), manifest);
  await fs.chmod(path.join(stage, 'README.md'), 0o600);
  await assert.rejects(verifyPackage('v0.4.0', sha256(sums), team, pack()), /layout/);
  await fs.chmod(path.join(stage, 'README.md'), 0o644);
  pack();
  await assert.rejects(verifyPackage('v0.4.0', '0'.repeat(64), team, tarball), /approval/);
  await assert.rejects(verifyPackage('v0.4.0', sha256(sums), 'WRONGID000', tarball), /approval/);
  const consumer = path.join(dir, 'consumer');
  execFileSync('npm', ['install', '--prefix', consumer, '--no-save', '--ignore-scripts', '--no-audit', '--no-fund',
    '--offline', tarball], options);
  const bad = spawnSync(process.execPath, [prepare[0], 'v0.4.0', '0'.repeat(64), team, assets, 'bad'], options);
  assert.notEqual(bad.status, 0);
  assert.match(bad.stderr, /explicitly approved digest/);

  await fs.appendFile(path.join(stage, 'bin/cf.mjs'), '\n// changed\n');
  await assert.rejects(verifyPackage('v0.4.0', sha256(sums), team, pack()), /reviewed wrapper/);
  await fs.writeFile(path.join(stage, 'bin/extra'), 'unapproved');
  await assert.rejects(verifyPackage('v0.4.0', sha256(sums), team, pack()), /layout/);

  const current = manifest.archives.find(entry => entry.platform === process.platform && entry.arch === process.arch);
  if (!current) return;
  const cache = path.join(dir, 'offline-cache');
  const cached = path.join(cache, 'codefoundry', 'cli', current.binarySha256);
  await fs.mkdir(cached, { recursive: true });
  const mac = process.platform === 'darwin';
  if (mac) {
    for (const [i, name] of [macExecutable, ...resources].entries()) {
      const file = path.join(cached, name);
      await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
      await fs.writeFile(file, i ? fixtureResources[i - 1] : header(process.arch), { mode: 0o700 });
    }
  } else await fs.writeFile(path.join(cached, 'cf'), binary, { mode: 0o700 });
  const result = spawnSync(path.join(consumer, 'node_modules/.bin/cf'), ['hello', 'two words'], {
    ...options, env: { ...options.env, XDG_CACHE_HOME: cache }
  });
  if (mac) {
    assert.equal(result.status, 1);
    assert.match(result.stderr, /xattr/);
    assert.equal(result.stdout, '');
  } else {
    assert.equal(result.status, 7);
    assert.equal(result.stdout, 'native:hello two words\n');
  }
});

test('restrictive checkout permissions and umask produce the same npm tarball', async t => {
  const { dir, assets, sums } = await fixture(t);
  const copy = path.join(dir, 'copy');
  await fs.mkdir(copy);
  for (const name of ['bin', 'lib', 'scripts', 'package.json', 'README.md']) {
    await fs.cp(path.join(root, name), path.join(copy, name), { recursive: true });
  }
  await fs.chmod(path.join(copy, 'README.md'), 0o600);
  await fs.chmod(path.join(copy, 'lib/download.mjs'), 0o700);
  const build = async (checkout, mask) => {
    const stage = path.join(dir, 'stage-' + mask);
    const options = { cwd: dir, encoding: 'utf8', env: offlineEnv(dir) };
    execFileSync(process.execPath, [
      `--import=data:text/javascript,process.umask(${mask})`,
      path.join(checkout, 'scripts/prepare-candidate.mjs'), 'v0.4.0', sha256(sums), team, assets, stage
    ], options);
    const file = execFileSync('npm', ['pack', stage, '--offline', '--ignore-scripts', '--silent'], options).trim();
    return fs.readFile(path.join(dir, file));
  };
  assert.deepEqual(await build(copy, 0o077), await build(root, 0o022));
});

test('candidate rejects altered archives, unexpected checksum entries and archive layout', async t => {
  const { dir, assets, sums } = await fixture(t);
  const prepare = (digest, stage) => spawnSync(process.execPath,
    [path.join(root, 'scripts/prepare-candidate.mjs'), 'v0.4.0', digest, team, assets, path.join(dir, stage)], { encoding: 'utf8' });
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
  assert.match(prepare(sha256(updated), 'layout').stderr, /archive layout/);
});

test('a missing team, a wrong CPU or a symlink cannot produce a Mac candidate', async t => {
  const { dir, assets, sums, manifest } = await fixture(t);
  const script = path.join(root, 'scripts/prepare-candidate.mjs');
  const stage = path.join(dir, 'stage');
  const refuse = async (args, reason) => {
    const result = spawnSync(process.execPath, [script, 'v0.4.0', ...args], { encoding: 'utf8' });
    assert.equal(result.status, 1);
    assert.match(result.stderr, reason);
    await assert.rejects(fs.stat(stage), { code: 'ENOENT' });
  };
  await refuse([sha256(sums), assets, stage], /Usage/);
  await refuse([sha256(sums), '', assets, stage], /Team ID/);
  const [intel, silicon] = manifest.archives;
  const file = path.join(assets, intel.name);
  await fs.copyFile(path.join(assets, silicon.name), file);
  const changed = sums.toString().replace(intel.sha256, silicon.sha256);
  await fs.writeFile(path.join(assets, 'SHA256SUMS'), changed);
  await refuse([sha256(changed), team, assets, stage], /x64 Mach-O/);
  await fs.unlink(file);
  await fs.symlink(silicon.name, file);
  await refuse([sha256(changed), team, assets, stage], /Invalid archive/);
});

test('bounds release responses and redirects before extracting anything', async t => {
  const { dir, manifest } = await fixture(t);
  const entry = manifest.archives[2];
  const load = fetchAsset => getBinary(manifest, manifest.version, {
    cacheRoot: dir, platform: entry.platform, arch: entry.arch, fetchAsset
  });
  const redirect = location => new Response(null, { status: 302, headers: { location } });
  for (const [response, reason] of [
    [() => new Response(null, { status: 404 }), /404/],
    [() => new Response(null, { status: 301 }), /no location/],
    [() => redirect('https://github.com/loop'), /Too many/],
    [() => redirect('http://github.com/download'), /Unexpected/],
    [() => redirect('https://github.com:8080/download'), /Unexpected/],
    [() => new Response(Buffer.alloc(entry.size + 1)), /exceeds/],
    [() => new Response('x', { headers: { 'content-length': '1' } }), /size mismatch/]
  ]) await assert.rejects(load(response), reason);
});

test('rejects symlinks, non-executable files and empty binaries', async t => {
  const { dir } = await fixture(t);
  const archive = path.join(dir, 'invalid.tar.gz');
  const file = path.join(dir, 'cf');
  const extract = () => {
    execFileSync('tar', ['-czf', archive, '-C', dir, 'cf']);
    return extractArchive(archive, 'linux');
  };
  await fs.truncate(file);
  assert.throws(extract, /empty/);
  await fs.chmod(file, 0o644);
  assert.throws(extract, /regular executable/);
  await fs.unlink(file);
  await fs.symlink('missing', file);
  assert.throws(extract, /regular executable/);
});
