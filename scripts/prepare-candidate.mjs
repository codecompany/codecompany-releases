import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractBinary, sha256 } from '../lib/archive.mjs';
import { archiveName, packageName, targets, validateManifest, versionFromTag } from '../lib/manifest.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const [tag, approvedDigest, assets, stage] = process.argv.slice(2);
const version = versionFromTag(tag);
if (!/^[a-f0-9]{64}$/.test(approvedDigest || '') || !assets || !stage) {
  throw new Error('Usage: prepare-candidate.mjs TAG APPROVED_SHA256SUMS_SHA256 ASSET_DIRECTORY NEW_STAGE');
}
const sums = await fs.readFile(path.join(assets, 'SHA256SUMS'));
if (sha256(sums) !== approvedDigest) throw new Error('SHA256SUMS does not match the explicitly approved digest.');
const lines = sums.toString('utf8').trimEnd().split('\n');
const expected = new Map(targets.map(([platform, , nativeArch]) => [archiveName(version, platform, nativeArch), null]));
for (const line of lines) {
  const match = /^([a-f0-9]{64}) [ *]([A-Za-z0-9._-]+)$/.exec(line);
  if (!match || !expected.has(match[2]) || expected.get(match[2]) !== null) throw new Error('Unexpected or duplicate SHA256SUMS entry.');
  expected.set(match[2], match[1]);
}
if ([...expected.values()].some(value => value === null)) throw new Error('SHA256SUMS is missing an archive.');
const archives = [];
for (const [platform, arch, nativeArch] of targets) {
  const name = archiveName(version, platform, nativeArch);
  const file = path.join(assets, name);
  const bytes = await fs.readFile(file);
  if (sha256(bytes) !== expected.get(name)) throw new Error(`Checksum mismatch: ${name}`);
  const binary = extractBinary(file);
  archives.push({ platform, arch, name, size: bytes.length, sha256: expected.get(name), binarySize: binary.length, binarySha256: sha256(binary) });
}
const manifest = validateManifest({ schemaVersion: 1, version, checksumsSha256: approvedDigest, archives }, version);
const pkg = JSON.parse(await fs.readFile(path.join(root, 'package.json'), 'utf8'));
if (pkg.name !== packageName || !pkg.private || pkg.dependencies || pkg.optionalDependencies) throw new Error('Unexpected package template.');
delete pkg.private;
delete pkg.scripts;
pkg.version = version;
await fs.mkdir(stage);
for (const name of ['bin', 'lib', 'README.md']) await fs.cp(path.join(root, name), path.join(stage, name), { recursive: true });
await fs.chmod(path.join(stage, 'bin/cf.mjs'), 0o755);
await fs.writeFile(path.join(stage, 'package.json'), JSON.stringify(pkg, null, 2) + '\n');
await fs.writeFile(path.join(stage, 'release-manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
