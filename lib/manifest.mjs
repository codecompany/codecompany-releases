import { sha256 } from './archive.mjs';

export const repository = 'codecompany/codecompany-releases';
export const packageName = '@code-company/cf';
export const targets = [
  ['darwin', 'x64', 'amd64'], ['darwin', 'arm64', 'arm64'],
  ['linux', 'x64', 'amd64'], ['linux', 'arm64', 'arm64']
];
const numeric = '(0|[1-9][0-9]*)';
const versionPattern = new RegExp(
  '^' + numeric + '\\.' + numeric + '\\.' + numeric + '(?:-([0-9A-Za-z-]+(?:\\.[0-9A-Za-z-]+)*))?$'
);
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);

export function requireTeamId(team) {
  if (typeof team !== 'string' || !/^[A-Z0-9]{10}$/.test(team)) throw new Error('Expected approved Apple Team ID.');
  return team;
}

export function versionFromTag(tag) {
  if (typeof tag !== 'string' || tag.length > 128 || !tag.startsWith('v')) throw new Error('Invalid release tag.');
  const version = tag.slice(1);
  const match = version.match(versionPattern);
  if (!match || match[4]?.split('.').some(part => /^0[0-9]+$/.test(part))) throw new Error('Invalid release version.');
  return version;
}

export function archiveName(version, platform, nativeArch) {
  return `cf_${version}_${platform}_${nativeArch}.tar.gz`;
}

export function approvedArchives(version, checksums, approvedDigest) {
  if (typeof checksums !== 'string' || !digest(approvedDigest) || sha256(checksums) !== approvedDigest) {
    throw new Error('SHA256SUMS does not match the explicitly approved digest.');
  }
  const expected = new Set(targets.map(([platform, , arch]) => archiveName(version, platform, arch)));
  const hashes = new Map();
  for (const line of checksums.replace(/\n$/, '').split('\n')) {
    const match = /^([a-f0-9]{64}) [ *]([A-Za-z0-9._-]+)$/.exec(line);
    if (!match || !expected.delete(match[2])) throw new Error('Unexpected or duplicate SHA256SUMS entry.');
    hashes.set(match[2], match[1]);
  }
  if (expected.size) throw new Error('SHA256SUMS is missing an archive.');
  return hashes;
}

export function validateManifest(manifest, version) {
  if (typeof version !== 'string') throw new Error('Invalid release version.');
  versionFromTag('v' + version);
  if (manifest?.schemaVersion !== 3 || manifest.version !== version ||
      !Array.isArray(manifest.archives) ||
      manifest.archives.length !== targets.length) throw new Error('Invalid release manifest.');
  requireTeamId(manifest.appleTeamId);
  const hashes = approvedArchives(version, manifest.checksums, manifest.checksumsSha256);
  for (const [platform, arch, nativeArch] of targets) {
    const matches = manifest.archives.filter(item => item?.platform === platform && item?.arch === arch);
    const entry = matches[0];
    if (matches.length !== 1 || entry.name !== archiveName(version, platform, nativeArch) ||
        (platform === 'darwin' && !digest(entry.resourcesSha256)) ||
        entry.sha256 !== hashes.get(entry.name) || !digest(entry.binarySha256) ||
        !Number.isSafeInteger(entry.size) || entry.size < 1 || entry.size > 200 * 1024 * 1024 ||
        !Number.isSafeInteger(entry.binarySize) || entry.binarySize < 1 || entry.binarySize > 256 * 1024 * 1024) {
      throw new Error('Invalid release archive metadata.');
    }
  }
  return manifest;
}

export function selectArchive(manifest, platform, arch) {
  const entry = manifest.archives.find(item => item.platform === platform && item.arch === arch);
  if (!entry) throw new Error(`Unsupported platform: ${platform}/${arch}.`);
  return entry;
}
