import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import { fixture, header, team } from '../fixtures/archives.mjs';
import { extractArchive, macExecutable, resources } from '../lib/archive.mjs';
import { getBinary } from '../lib/download.mjs';
import {
  checkMachO, nativeExecution, propagateQuarantine, quarantineArchive, readQuarantine, verifyMacExecution
} from '../lib/macos.mjs';
import { nativeIntelHardware, requireQualificationHost } from '../scripts/qualify-macos.mjs';

const native = { skip: process.platform !== 'darwin' };
const attribute = 'com.apple.quarantine';
const ok = (stdout = '') => ({ status: 0, stdout });
const marker = Buffer.from('0281;12345678;test;fixture').toString('hex');
const denied = { status: 3, stdout: '' };

test('native macOS: stdout loses quarantine, explicit propagation survives cache placement', native, async t => {
  const { dir, assets, manifest } = await fixture(t);
  const archive = path.join(assets, manifest.archives[0].name);
  const original = quarantineArchive(archive, 'https://example.invalid/fixture.tar.gz');
  const staged = path.join(dir, 'staged');
  const cached = path.join(dir, 'cached');
  await fs.writeFile(staged, extractArchive(archive, 'darwin').binary, { flag: 'wx', mode: 0o600 });
  const attributes = childProcess.execFileSync('/usr/bin/xattr', [staged], { encoding: 'utf8' });
  assert.ok(!attributes.split('\n').includes(attribute));
  propagateQuarantine(archive, staged, original);
  await fs.link(staged, cached);
  await fs.unlink(staged);
  assert.equal(readQuarantine(cached), original);
  assert.equal(readQuarantine(archive), original);
  const app = path.join(dir, 'cf.app');
  propagateQuarantine(archive, app, original);
  propagateQuarantine(archive, path.join(dir, macExecutable), original);
  assert.throws(() => verifyMacExecution(app, team), /codesign|Gatekeeper/);
  assert.equal(readQuarantine(cached), original);
});

test('native macOS: unsigned cold download is refused with no executable in the cache', native, async t => {
  const { dir, assets, manifest } = await fixture(t);
  const entry = manifest.archives.find(item => item.platform === 'darwin' && item.arch === process.arch);
  const archive = await fs.readFile(path.join(assets, entry.name));
  const options = { cacheRoot: dir, fetchAsset: () => new Response(archive) };
  await assert.rejects(getBinary(manifest, manifest.version, options), /codesign|Gatekeeper/);
  assert.deepEqual(await fs.readdir(path.join(dir, 'codefoundry', 'cli', entry.binarySha256)), []);
});

test('Mach-O checks reject truncation, wrong CPU, scripts, universal images and non-executables', () => {
  for (const arch of ['x64', 'arm64']) {
    const bytes = header(arch);
    checkMachO(bytes, arch);
    for (let length = 0; length < bytes.length; length++) {
      assert.throws(() => checkMachO(bytes.subarray(0, length), arch), /Mach-O/);
    }
    assert.throws(() => checkMachO(bytes, arch === 'arm64' ? 'x64' : 'arm64'), /Mach-O/);
    for (const [offset, value] of [[0, 0xbebafeca], [0, 0], [12, 6], [12, 0]]) {
      const invalid = Buffer.from(bytes);
      invalid.writeUInt32LE(value, offset);
      assert.throws(() => checkMachO(invalid, arch), /Mach-O/);
    }
    assert.throws(() => checkMachO(Buffer.from('#!/bin/sh\n'.repeat(5)), arch), /Mach-O/);
  }
});

test('Intel family 7 requires independent 64-bit evidence and never qualifies as a Mach-O CPU', t => {
  const values = {
    '-m': ok('x86_64'), 'hw.cputype': ok('7'), 'hw.cpu64bit_capable': ok('1'),
    'machdep.cpu.vendor': ok('GenuineIntel'), 'sysctl.proc_translated': ok('0')
  };
  t.mock.method(childProcess, 'spawnSync', (cmd, args) => {
    assert.equal(cmd, args[0] === '-m' ? '/usr/bin/uname' : '/usr/sbin/sysctl');
    return values[args.at(-1)];
  });
  assert.equal(nativeIntelHardware(), true);
  const binary = header('x64');
  binary.writeUInt32LE(7, 4);
  assert.throws(() => checkMachO(binary, 'x64'), /Mach-O/);
  for (const [key, fault] of [
    ['-m', ok('arm64')], ['hw.cputype', ok('16777228')], ['hw.cputype', ok('07')],
    ['hw.cpu64bit_capable', ok('0')], ['machdep.cpu.vendor', ok('unknown')],
    ['sysctl.proc_translated', ok('1')], ['sysctl.proc_translated', denied],
    ['hw.cputype', denied], ['hw.cputype', { ...ok('7'), stderr: 'warning' }],
    ['hw.cputype', { ...ok('7'), error: new Error('timeout') }],
    ['hw.cputype', { ...ok('7'), signal: 'SIGKILL' }]
  ]) {
    const original = values[key];
    values[key] = fault;
    assert.equal(nativeIntelHardware(), false, key);
    values[key] = original;
  }
  values['sysctl.proc_translated'] = { status: 1, stdout: '', stderr: "sysctl: unknown oid 'sysctl.proc_translated'\n" };
  assert.equal(nativeIntelHardware(), true);
  values['hw.cputype'] = ok('16777223');
  assert.equal(nativeIntelHardware(), true);
});

test('native host guard rejects wrong OS or CPU, translation and unknown state', t => {
  assert.throws(() => requireQualificationHost('universal'));
  assert.throws(() => requireQualificationHost(process.arch === 'arm64' ? 'x64' : 'arm64'));
  if (process.platform !== 'darwin') {
    assert.throws(() => requireQualificationHost(process.arch));
    return;
  }
  const system = childProcess.spawnSync;
  let fault;
  t.mock.method(childProcess, 'spawnSync', (cmd, args, options) =>
    args.at(-1) === fault?.[0] ? fault[1] : system(cmd, args, options));
  requireQualificationHost(process.arch);
  for (fault of [['-m', ok('unknown')], ['hw.cputype', ok('0')], ['sysctl.proc_translated', ok('1')],
    ['sysctl.proc_translated', ok('')], ['sysctl.proc_translated', denied]]) {
    assert.throws(() => requireQualificationHost(process.arch), /macOS/);
  }
});

test('the missing translation OID is specific to a verified Intel host', t => {
  const absent = { status: 1, stdout: '', stderr: "sysctl: unknown oid 'sysctl.proc_translated'\n" };
  let probe = absent;
  let vendor = 'GenuineIntel';
  t.mock.method(childProcess, 'spawnSync', (_, args) => args.at(-1) === 'machdep.cpu.vendor' ? ok(vendor) : probe);
  assert.equal(nativeExecution('x64'), true);
  assert.equal(nativeExecution('arm64'), false);
  vendor = 'unknown';
  assert.equal(nativeExecution('x64'), false);
  vendor = 'GenuineIntel';
  for (probe of [denied, ok('1'), ok(''), { ...absent, error: { code: 'ENOENT' } },
    { ...absent, signal: 'SIGKILL' }, { ...absent, stderr: 'permission denied' }, { ...absent, stdout: '1' }]) {
    assert.equal(nativeExecution('x64'), false);
  }
});

test('malformed or conflicting quarantine is refused without overwriting it', t => {
  let value;
  t.mock.method(childProcess, 'spawnSync', (command, args) => {
    assert.equal(command, '/usr/bin/xattr');
    assert.ok(!args.includes('-wx'));
    return ok(args[0] === '-px' ? value : attribute);
  });
  for (value of ['', '0', '00', 'zz', marker + 'f', Buffer.from('0000;1;;').toString('hex')]) {
    assert.throws(() => readQuarantine('/test'), /quarantine/);
  }
  value = marker;
  assert.equal(quarantineArchive('/test', 'https://example.invalid'), marker);
  assert.throws(() => propagateQuarantine('/archive', '/test', '00'), /quarantine/);
  propagateQuarantine('/archive', '/test', marker);
});

test('policy verifies the pinned notarized Developer ID and Gatekeeper, failing on any tool error', t => {
  const commands = [];
  let failure;
  t.mock.method(childProcess, 'spawnSync', (cmd, args, options) => {
    assert.ok(options.timeout > 0);
    assert.ok(path.isAbsolute(cmd));
    commands.push([cmd, ...args]);
    if (failure?.at === commands.length) return failure.result;
    if (cmd === '/usr/bin/xattr') return ok(marker);
    return ok(args[0] === '--status' ? 'assessments enabled\n' : '');
  });
  const check = () => verifyMacExecution('/fixture', team, marker);
  assert.equal(check(), marker);
  assert.deepEqual(commands.map(call => call[1]), ['-px', '-px', '--status', '--verify', '--assess', '-px', '-px']);
  assert.deepEqual(commands[3].slice(0, 4), ['/usr/bin/codesign', '--verify', '--strict', '--all-architectures']);
  assert.match(commands[3][4], /anchor apple generic .*subject\.OU\] = "TESTONLY00" and notarized$/);
  assert.equal(commands[1].at(-1), '/fixture/Contents/MacOS/cf');
  assert.equal(commands[3].at(-1), '/fixture');
  assert.deepEqual(commands[4], ['/usr/sbin/spctl', '--assess', '--type', 'execute',
    '--ignore-cache', '--no-cache', '/fixture']);
  for (const [at, result] of [
    [1, denied], [2, denied], [3, ok('assessments disabled')], [3, ok('')], [4, denied], [5, denied],
    [5, { error: { code: 'ENOENT' } }], [5, { signal: 'SIGKILL', status: null }],
    [6, ok(Buffer.from('0281;2;;').toString('hex'))], [7, denied]
  ]) {
    commands.length = 0;
    failure = { at, result };
    assert.throws(check, /macOS|Gatekeeper/);
    assert.equal(commands.length, at);
  }
});

test('simulated cold and warm policies check both targets without launching anything', async t => {
  const { dir, assets, manifest } = await fixture(t);
  let assessments = 0;
  let fault;
  const marked = new Set();
  t.mock.method(childProcess, 'spawnSync', (cmd, args) => {
    if (fault === args[0]) return denied;
    if (cmd === '/usr/bin/osascript') {
      assert.match(args.at(-1), /^https:\/\/github.com\/codecompany\/codecompany-releases\/releases\/download\//);
      marked.add(args.at(-2));
    } else if (cmd === '/usr/bin/xattr') {
      if (args[0] === '-wx') {
        assert.equal(args[2], marker);
        marked.add(args.at(-1));
      } else if (args[0] === '-px') {
        return ok(marker);
      } else return ok(marked.has(args[0]) ? attribute : '');
    } else if (args[0] === '--status') return ok('assessments enabled');
    else if (args[0] === '--assess') assessments++;
    else assert.equal(args[0], '--verify');
    return ok();
  });
  for (const entry of manifest.archives.filter(item => item.platform === 'darwin')) {
    const bytes = await fs.readFile(path.join(assets, entry.name));
    const options = { cacheRoot: dir, platform: 'darwin', arch: entry.arch, fetchAsset: () => new Response(bytes) };
    const load = () => getBinary(manifest, manifest.version, options);
    const folder = path.join(dir, 'codefoundry', 'cli', entry.binarySha256);
    for (fault of ['-l', '-wx', '--verify', '--assess']) {
      await assert.rejects(load(), /Execution refused/);
      assert.deepEqual(await fs.readdir(folder), []);
    }
    fault = undefined;
    const wrong = structuredClone(manifest);
    wrong.archives.find(item => item.name === entry.name).resourcesSha256 = 'a'.repeat(64);
    await assert.rejects(getBinary(wrong, manifest.version, options), /resource checksum/);
    const before = assessments;
    const file = await load();
    options.fetchAsset = () => assert.fail('cache hit must not redownload');
    assert.equal(await load(), file);
    assert.equal(assessments, before + 2);
    for (fault of ['-px', '--verify', '--assess']) await assert.rejects(load(), /Execution refused/);
    fault = undefined;
    assert.equal(file, path.join(folder, macExecutable));
    const ticket = path.join(folder, resources.at(-1));
    const original = await fs.readFile(ticket);
    await fs.writeFile(ticket, 'corrupt');
    await assert.rejects(load(), /Invalid macOS resources/);
    await fs.truncate(ticket, 1024 * 1024 + 1);
    await assert.rejects(load(), /resource size/);
    await fs.writeFile(ticket, original);
    await fs.chmod(ticket, 0o666);
    await assert.rejects(load(), /Unsafe cache/);
    await fs.chmod(ticket, 0o600);
    await fs.writeFile(file, Buffer.alloc(entry.binarySize));
    await assert.rejects(load(), /cache checksum/);
    await fs.writeFile(file, 'corrupt');
    await assert.rejects(load(), /Invalid macOS cache/);
    const app = path.join(folder, 'cf.app');
    await fs.rename(app, app + '.old');
    await fs.symlink(app + '.old', app);
    await assert.rejects(load(), /Unsafe/);
  }
});

test('macOS archives require the exact bundle and reject symlinked tickets', async t => {
  const { dir, assets, manifest } = await fixture(t);
  const archive = path.join(assets, manifest.archives[0].name);
  const pack = (...members) => childProcess.execFileSync('tar', ['-czf', archive, '-C', dir, ...members]);
  const extract = () => extractArchive(archive, 'darwin');
  pack('cf');
  assert.throws(extract, /archive layout/);
  pack(macExecutable, ...resources.slice(0, -1));
  assert.throws(extract, /archive layout/);
  pack(macExecutable, ...resources, 'cf');
  assert.throws(extract, /archive layout/);
  const ticket = path.join(dir, resources.at(-1));
  await fs.unlink(ticket);
  await fs.symlink('Info.plist', ticket);
  pack(macExecutable, ...resources);
  assert.throws(extract, /regular resources/);
});

test('native macOS: both app and executable need quarantine before assessment', native, async t => {
  const { assets, manifest, dir } = await fixture(t);
  const archive = path.join(assets, manifest.archives[0].name);
  const original = quarantineArchive(archive, 'https://example.invalid/fixture.tar.gz');
  const bundle = path.join(dir, 'cf.app');
  propagateQuarantine(archive, bundle, original);
  assert.throws(() => verifyMacExecution(bundle, team), /xattr/);
  assert.equal(readQuarantine(bundle), original);
  const other = path.join(dir, 'another.app');
  const executable = path.join(other, 'Contents/MacOS/cf');
  await fs.mkdir(path.dirname(executable), { recursive: true });
  await fs.writeFile(executable, header('arm64'), { flag: 'wx' });
  propagateQuarantine(archive, executable, original);
  assert.throws(() => verifyMacExecution(other, team), /xattr/);
  assert.equal(readQuarantine(executable), original);
});
