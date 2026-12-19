import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';

export const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

export function extractBinary(archive) {
  const options = { maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] };
  const listing = execFileSync('tar', ['-tzf', archive], { ...options, encoding: 'utf8', maxBuffer: 1024 * 1024 });
  if (listing !== 'cf\n') throw new Error('Archive must contain exactly one root entry named cf.');
  const details = execFileSync('tar', ['-tvzf', archive], { ...options, encoding: 'utf8', maxBuffer: 1024 * 1024 });
  if (!details.startsWith('-')) throw new Error('Archive entry must be a regular file.');
  const binary = execFileSync('tar', ['-xOzf', archive, 'cf'], options);
  if (!binary.length) throw new Error('Archive contains an empty cf executable.');
  return binary;
}
