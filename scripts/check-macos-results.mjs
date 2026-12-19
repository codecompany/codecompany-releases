import fs from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { selectArchive } from '../lib/manifest.mjs';
import { approvedCandidate } from './verify-package.mjs';

// Consistency check only. The operator must authenticate both original run records.
export function checkResults(manifest, integrity, intel, silicon) {
  for (const [arch, report] of [['x64', intel], ['arm64', silicon]]) {
    const entry = selectArchive(manifest, 'darwin', arch);
    if (report?.platform !== 'darwin' || report.arch !== arch || report.tag !== 'v' + manifest.version ||
        report.appleTeamId !== manifest.appleTeamId || report.checksumsSha256 !== manifest.checksumsSha256 ||
        report.integrity !== integrity || report.archive !== entry.name || report.binarySha256 !== entry.binarySha256 ||
        report.cold !== 'passed' || report.cached !== 'passed' ||
        typeof report.kernel !== 'string' || !/^\d+\.\d+\.\d+$/.test(report.kernel) ||
        typeof report.node !== 'string' || !/^v\d+\.\d+\.\d+$/.test(report.node) ||
        Number(report.node.slice(1).split('.')[0]) < 22) {
      throw new Error(`Missing, inconsistent or failed native macOS ${arch} result.`);
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [tag, digest, team, candidate, expected, intel, silicon, ...extra] = process.argv.slice(2);
  if (!silicon || extra.length) {
    throw new Error('Expected TAG CHECKSUMS_SHA256 TEAM_ID TARBALL SRI INTEL_JSON ARM_JSON.');
  }
  const manifest = await approvedCandidate(tag, digest, team, candidate, expected);
  checkResults(manifest, expected, JSON.parse(await fs.readFile(intel)), JSON.parse(await fs.readFile(silicon)));
  console.log('Both records match the same candidate. Independent review of each native run is required.');
}
