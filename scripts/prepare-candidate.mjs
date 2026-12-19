import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractArchive, resourceDigest, sha256 } from '../lib/archive.mjs';
import {
  approvedArchives, archiveName, requireTeamId, targets, validateManifest, versionFromTag
} from '../lib/manifest.mjs';
import { checkMachO } from '../lib/macos.mjs';
import { candidatePackage, runtimeFiles } from './template.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const [tag, approvedDigest, team, assets, stage] = process.argv.slice(2);
const version = versionFromTag(tag);
if (process.argv.length !== 7 || !/^[a-f0-9]{64}$/.test(approvedDigest) || !assets || !stage) {
  throw new Error('Usage: prepare-candidate.mjs TAG CHECKSUMS_SHA256 APPLE_TEAM_ID ASSET_DIRECTORY NEW_STAGE');
}
const appleTeamId = requireTeamId(team);
const checksums = await fs.readFile(path.join(assets, 'SHA256SUMS'), 'utf8');
const expected = approvedArchives(version, checksums, approvedDigest);
const archives = [];
for (const [platform, arch, nativeArch] of targets) {
  const name = archiveName(version, platform, nativeArch);
  const file = path.join(assets, name);
  const stat = await fs.lstat(file);
  if (!stat.isFile() || stat.size > 200 * 1024 * 1024) throw new Error(`Invalid archive: ${name}`);
  const bytes = await fs.readFile(file);
  if (sha256(bytes) !== expected.get(name)) throw new Error(`Checksum mismatch: ${name}`);
  const { binary, files } = extractArchive(file, platform);
  if (platform === 'darwin') checkMachO(binary, arch);
  archives.push({
    platform, arch, name, size: bytes.length, sha256: expected.get(name),
    binarySize: binary.length, binarySha256: sha256(binary),
    ...(platform === 'darwin' && { resourcesSha256: resourceDigest(files) })
  });
}
const manifest = validateManifest({
  schemaVersion: 3, version, appleTeamId, checksums, checksumsSha256: approvedDigest, archives
}, version);
const pkg = await candidatePackage(version);
await fs.mkdir(stage, { mode: 0o700 });
for (const name of runtimeFiles) {
  const destination = path.join(stage, name);
  await fs.mkdir(path.dirname(destination), { recursive: true });
  await fs.copyFile(path.join(root, name), destination);
  // npm pack records the mode even when two checkouts have identical bytes.
  await fs.chmod(destination, name === pkg.bin.cf ? 0o755 : 0o644);
}
for (const [name, data] of [['package.json', pkg], ['release-manifest.json', manifest]]) {
  const destination = path.join(stage, name);
  await fs.writeFile(destination, JSON.stringify(data, null, 2) + '\n', { flag: 'wx' });
  await fs.chmod(destination, 0o644);
}
