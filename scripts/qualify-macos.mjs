import childProcess from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { macExecutable, sha256 } from '../lib/archive.mjs';
import { nativeExecution, requireNativeMac, checkMachO, verifyMacExecution } from '../lib/macos.mjs';
import { packageName, selectArchive } from '../lib/manifest.mjs';
import { candidatePackage, runtimeFiles } from './template.mjs';
import { approvedCandidate } from './verify-package.mjs';

// Intel macOS can report the x86 family (7) in hw.cputype without the
// ABI64 bit required in the Mach-O header. Keep host probes separate from
// the byte-for-byte verified launcher shipped in the npm package.
export function nativeIntelHardware() {
  const probe = (command, args) => {
    const result = childProcess.spawnSync(command, args, {
      encoding: 'utf8', timeout: 5000, maxBuffer: 4096,
      env: { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', LC_ALL: 'C' }
    });
    if (result.error || result.signal || result.status !== 0 || result.stderr?.trim()) return '';
    return result.stdout.trim();
  };
  const sysctl = key => probe('/usr/sbin/sysctl', ['-n', key]);
  return probe('/usr/bin/uname', ['-m']) === 'x86_64' &&
    ['7', '16777223'].includes(sysctl('hw.cputype')) &&
    sysctl('hw.cpu64bit_capable') === '1' &&
    sysctl('machdep.cpu.vendor') === 'GenuineIntel' && nativeExecution('x64');
}

export function requireQualificationHost(arch) {
  if (arch !== 'x64') return requireNativeMac(arch);
  if (process.platform !== 'darwin' || process.arch !== 'x64' || !nativeIntelHardware()) {
    throw new Error('Qualification requires native macOS on an Intel x64 host.');
  }
}

export function checkVersion(stdout, version) {
  if (stdout !== `cf ${version}\n`) throw new Error('Unexpected cf --version output.');
}

async function checkCache(cache, entry, team) {
  const directory = path.join(cache, 'codefoundry', 'cli', entry.binarySha256);
  const file = path.join(directory, macExecutable);
  const info = await fs.lstat(file);
  if (!info.isFile() || info.nlink !== 1 || info.size !== entry.binarySize) throw new Error('Invalid cache file.');
  const bytes = await fs.readFile(file);
  if (sha256(bytes) !== entry.binarySha256) throw new Error('Cached executable checksum mismatch.');
  checkMachO(bytes, entry.arch);
  verifyMacExecution(path.join(directory, 'cf.app'), team);
  return info.ino;
}

async function installedLauncher(dir, manifest) {
  const launcher = path.join(dir, 'node_modules/.bin/cf');
  const root = path.join(dir, 'node_modules', packageName);
  const read = name => fs.readFile(path.join(root, name));
  if (await fs.realpath(launcher) !== await fs.realpath(path.join(root, 'bin/cf.mjs')) ||
      !isDeepStrictEqual(JSON.parse(await read('package.json')), await candidatePackage(manifest.version)) ||
      !isDeepStrictEqual(JSON.parse(await read('release-manifest.json')), manifest)) {
    throw new Error('Installed package differs from the verified candidate.');
  }
  for (const name of runtimeFiles) {
    if (!(await read(name)).equals(await fs.readFile(new URL('../' + name, import.meta.url)))) {
      throw new Error('Installed wrapper mismatch: ' + name);
    }
  }
  return launcher;
}

async function exercise(dir, candidate, manifest, entry) {
  const cache = path.join(dir, 'cache');
  const options = {
    cwd: dir, maxBuffer: 64 * 1024, encoding: 'utf8', timeout: 120_000,
    env: {
      HOME: dir, XDG_CACHE_HOME: cache, PATH: path.dirname(process.execPath) + ':/usr/bin:/bin:/usr/sbin:/sbin',
      NPM_CONFIG_USERCONFIG: path.join(dir, 'user.npmrc'), NPM_CONFIG_GLOBALCONFIG: path.join(dir, 'global.npmrc'),
      NPM_CONFIG_UPDATE_NOTIFIER: 'false'
    }
  };
  childProcess.execFileSync('npm', [
    'install', '--prefix', dir, '--offline', '--no-save', '--ignore-scripts', '--no-audit', '--no-fund', candidate
  ], options);

  const launcher = await installedLauncher(dir, manifest);
  const run = () => checkVersion(childProcess.execFileSync(launcher, ['--version'], options), manifest.version);
  run();
  const first = await checkCache(cache, entry, manifest.appleTeamId);
  run();
  if (await checkCache(cache, entry, manifest.appleTeamId) !== first) throw new Error('Cache entry replaced.');
}

// A real cold launch contacts the public release host. Offline tests never invoke this path.
export async function qualify([arch, tag, digest, team, tarball, expected, ...extra]) {
  requireQualificationHost(arch);
  if (!expected || extra.length) throw new Error('Expected ARCH TAG CHECKSUMS_SHA256 TEAM_ID TARBALL SHA512_SRI.');
  const candidate = path.resolve(tarball);
  const manifest = await approvedCandidate(tag, digest, team, candidate, expected);
  const entry = selectArchive(manifest, 'darwin', arch);
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cf-qualify-'));
  try {
    await exercise(dir, candidate, manifest, entry);
    return {
      platform: process.platform, arch: process.arch, tag, appleTeamId: team,
      checksumsSha256: digest, integrity: expected,
      archive: entry.name, binarySha256: entry.binarySha256, kernel: os.release(), node: process.version,
      cold: 'passed', cached: 'passed'
    };
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    console.log(JSON.stringify(await qualify(process.argv.slice(2))));
  } catch (error) {
    console.error('macOS qualification failed: ' + error.message);
    process.exitCode = 1;
  }
}
