export const repository = 'codecompany/codecompany-releases';
export const packageName = '@codefoundry/cli';
export const targets = [
  ['darwin', 'x64', 'amd64'], ['darwin', 'arm64', 'arm64'],
  ['linux', 'x64', 'amd64'], ['linux', 'arm64', 'arm64']
];
const numeric = '(0|[1-9][0-9]*)';
const versionPattern = new RegExp('^' + numeric + '\\.' + numeric + '\\.' + numeric + '(?:-([0-9A-Za-z-]+(?:\\.[0-9A-Za-z-]+)*))?$');
const digest = /^[a-f0-9]{64}$/;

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

export function validateManifest(manifest, version) {
  versionFromTag('v' + version);
  if (manifest?.schemaVersion !== 1 || manifest.version !== version ||
      !digest.test(manifest.checksumsSha256) || !Array.isArray(manifest.archives) ||
      manifest.archives.length !== targets.length) throw new Error('Invalid release manifest.');
  for (const [platform, arch, nativeArch] of targets) {
    const matches = manifest.archives.filter(item => item?.platform === platform && item?.arch === arch);
    const entry = matches[0];
    if (matches.length !== 1 || entry.name !== archiveName(version, platform, nativeArch) ||
        !digest.test(entry.sha256) || !digest.test(entry.binarySha256) ||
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
