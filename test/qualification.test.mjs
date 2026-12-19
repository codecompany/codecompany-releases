import assert from 'node:assert/strict';
import childProcess, { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fixture, header, offlineEnv, root, team } from '../fixtures/archives.mjs';
import { macExecutable, sha256 } from '../lib/archive.mjs';
import { checkVersion, qualify } from '../scripts/qualify-macos.mjs';
import { integrity } from '../scripts/verify-package.mjs';
import { checkResults } from '../scripts/check-macos-results.mjs';

test('the two native records must be distinct and bound to one candidate', async t => {
  const { dir, assets, manifest } = await fixture(t);
  const { archive, sri } = packFixture(dir, assets, manifest.checksumsSha256);
  const [intel, silicon] = manifest.archives.slice(0, 2).map(entry => ({
    platform: 'darwin', arch: entry.arch, tag: 'v' + manifest.version, appleTeamId: team,
    checksumsSha256: manifest.checksumsSha256, integrity: sri, archive: entry.name, binarySha256: entry.binarySha256,
    kernel: '25.5.0', node: 'v24.12.0', cold: 'passed', cached: 'passed'
  }));
  checkResults(manifest, sri, intel, silicon);
  assert.throws(() => checkResults(manifest, sri, intel), /arm64/);
  assert.throws(() => checkResults(manifest, sri, silicon, silicon), /x64/);
  for (const field of Object.keys(intel)) {
    assert.throws(() => checkResults(manifest, sri, { ...intel, [field]: 'invalid' }, silicon), /x64/);
    assert.throws(() => checkResults(manifest, sri, intel, { ...silicon, [field]: null }), /arm64/);
  }
  assert.throws(() => checkResults(manifest, sri, intel, { ...silicon, node: 'v20.0.0' }), /arm64/);
  const records = ['intel.json', 'silicon.json'].map(name => path.join(dir, name));
  const check = (...files) => spawnSync(process.execPath, [path.join(root, 'scripts/check-macos-results.mjs'),
    'v0.4.0', manifest.checksumsSha256, team, archive, sri, ...files], { encoding: 'utf8' });
  assert.equal(check().status, 1);
  assert.equal(check(...records).status, 1);
  fs.writeFileSync(records[0], JSON.stringify(intel));
  fs.writeFileSync(records[1], JSON.stringify(silicon));
  assert.equal(check(records[0], records[0]).status, 1);
  assert.equal(check(...records).status, 0);
});

function packFixture(dir, assets, digest) {
  const stage = path.join(dir, 'stage');
  const prepare = path.join(root, 'scripts/prepare-candidate.mjs');
  execFileSync(process.execPath, [prepare, 'v0.4.0', digest, team, assets, stage]);
  const archive = path.join(dir, execFileSync('npm', ['pack', stage, '--silent', '--ignore-scripts', '--offline'],
    { cwd: dir, encoding: 'utf8', env: offlineEnv(dir) }).trim());
  return { archive, sri: integrity(fs.readFileSync(archive)) };
}

test('only the exact release version is accepted', () => {
  checkVersion('cf 0.4.0\n', '0.4.0');
  for (const output of ['', 'cf 0.4.0', '0.4.0\n', 'cf 0.3.0\n', 'cf 0.4.0\nextra\n', 'cf 0.4.0-rc.1\n']) {
    assert.throws(() => checkVersion(output, '0.4.0'), /version/);
  }
});

test('qualification CLI fails closed on missing inputs and mismatched architecture', () => {
  const script = path.join(root, 'scripts/qualify-macos.mjs');
  for (const arch of ['x64', 'arm64', 'unknown']) {
    const result = spawnSync(process.execPath, [script, arch], { encoding: 'utf8' });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /qualification failed/);
    assert.equal(result.stdout, '');
  }
});

test('simulated qualification binds both invocations to the approved tarball and cache', {
  skip: process.platform !== 'darwin'
}, async t => {
  const { assets, dir, sums, manifest } = await fixture(t);
  const digest = sha256(sums);
  const entry = manifest.archives.find(item => item.platform === 'darwin' && item.arch === process.arch);
  const { archive, sri } = packFixture(dir, assets, digest);
  const request = [process.arch, 'v0.4.0', digest, team, archive, sri];
  await assert.rejects(qualify([...request.slice(0, 5), 'wrong']), /integrity/);
  await assert.rejects(qualify([...request, 'extra']), /Expected/);

  // Test the orchestration alone. No native fixture or launcher is executed.
  const system = childProcess.spawnSync;
  t.mock.method(childProcess, 'spawnSync', (cmd, args, options) => {
    if (cmd === '/usr/bin/uname' || cmd === '/usr/sbin/sysctl') return system(cmd, args, options);
    if (cmd === '/usr/bin/xattr') return { status: 0, stdout: Buffer.from('0281;1;;').toString('hex') };
    assert.ok(['/usr/bin/codesign', '/usr/sbin/spctl'].includes(cmd));
    return { status: 0, stdout: args[0] === '--status' ? 'assessments enabled' : '' };
  });
  let count, fault;
  t.mock.method(childProcess, 'execFileSync', (cmd, args, { env, cwd }) => {
    if (cmd === 'npm') {
      assert.equal(args[0], 'install');
      assert.equal(args.at(-1), archive);
      assert.ok(args.includes('--offline') && args.includes('--ignore-scripts'));
      execFileSync(cmd, args, { cwd, env: offlineEnv(cwd) });
      const pkg = path.join(cwd, 'node_modules/@code-company/cf');
      if (fault === 'install') fs.appendFileSync(path.join(pkg, 'bin/cf.mjs'), '\n// changed\n');
      if (fault === 'manifest') fs.writeFileSync(path.join(pkg, 'release-manifest.json'), '{}');
      return;
    }
    assert.equal(cmd, path.join(cwd, 'node_modules/.bin/cf'));
    assert.deepEqual(args, ['--version']);
    count++;
    const folder = path.join(env.XDG_CACHE_HOME, 'codefoundry', 'cli', entry.binarySha256);
    const file = path.join(folder, macExecutable);
    if (count === 1) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, header(process.arch));
    } else if (fault === 'replacement') {
      fs.renameSync(file, file + '.old');
      fs.writeFileSync(file, header(process.arch));
    } else if (fault === 'size') fs.truncateSync(file);
    else if (fault === 'tamper') fs.writeFileSync(file, Buffer.alloc(32));
    if (fault === 'exit') throw new Error('nonzero exit');
    return fault === 'version' && count === 2 ? 'cf 9.9.9\n' : 'cf 0.4.0\n';
  });
  for (const [failure, expected, runs] of [['install', /wrapper mismatch/, 0], ['manifest', /package differs/, 0],
    ['exit', /nonzero/, 1], ['version', /version/, 2], ['size', /Invalid cache/, 2], ['tamper', /checksum/, 2],
    ['replacement', /replaced/, 2]]) {
    count = 0;
    fault = failure;
    await assert.rejects(qualify(request), expected);
    assert.equal(count, runs);
  }
  count = 0;
  fault = undefined;
  const evidence = await qualify(request);
  assert.equal(count, 2);
  assert.equal(evidence.arch, process.arch);
  assert.equal(evidence.integrity, request.at(-1));
  assert.equal(evidence.binarySha256, entry.binarySha256);
});
