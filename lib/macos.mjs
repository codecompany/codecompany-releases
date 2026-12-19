import childProcess from 'node:child_process';
import path from 'node:path';
import { requireTeamId } from './manifest.mjs';

const cpus = { x64: 0x01000007, arm64: 0x0100000c };
const quarantine = 'com.apple.quarantine';
const xattr = '/usr/bin/xattr';

// Use Launch Services to create a web download event. Never synthesize approval flags.
const markDownload = `
ObjC.import('Foundation');
ObjC.import('CoreServices');
function run([path, source]) {
  const props = $.NSMutableDictionary.alloc.init;
  props.setObjectForKey($.kLSQuarantineTypeWebDownload, $.kLSQuarantineTypeKey);
  props.setObjectForKey($.NSURL.URLWithString(source), $.kLSQuarantineDataURLKey);
  if (!$.NSURL.fileURLWithPath(path).setResourceValueForKeyError(props, $.NSURLQuarantinePropertiesKey, Ref())) {
    throw Error('Could not apply quarantine');
  }
}`;

function runTool(command, args, input) {
  return childProcess.spawnSync(command, args, {
    input, encoding: 'utf8', timeout: 30_000, killSignal: 'SIGKILL', maxBuffer: 64 * 1024,
    env: { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', LC_ALL: 'C' }
  });
}

function tool(command, args, input) {
  const result = runTool(command, args, input);
  if (result.error || result.signal || result.status !== 0) {
    const reason = result.error?.code || result.signal || 'exit ' + result.status;
    const action = args[0].startsWith('-') ? args[0] : 'inspect';
    throw new Error(`macOS check failed: ${command} ${action} (${reason}). Execution refused.`);
  }
  return result.stdout.trim();
}

// Apple documents an absent translation OID on Intel. Distinguish exactly
// that response from a missing tool, failed probe or an emulated process.
export function nativeExecution(arch) {
  const result = runTool('/usr/sbin/sysctl', ['-n', 'sysctl.proc_translated']);
  if (result.error || result.signal) return false;
  if (result.status === 0) return result.stdout.trim() === '0' && !result.stderr?.trim();
  return arch === 'x64' && result.status === 1 && result.stdout === '' &&
    result.stderr?.trim() === "sysctl: unknown oid 'sysctl.proc_translated'" &&
    tool('/usr/sbin/sysctl', ['-n', 'machdep.cpu.vendor']) === 'GenuineIntel';
}

export function requireNativeMac(arch) {
  if (process.platform !== 'darwin' || !Object.hasOwn(cpus, arch) || process.arch !== arch ||
      tool('/usr/bin/uname', ['-m']) !== (arch === 'x64' ? 'x86_64' : 'arm64') ||
      tool('/usr/sbin/sysctl', ['-n', 'hw.cputype']) !== String(cpus[arch]) ||
      !nativeExecution(arch)) {
    throw new Error('Qualification requires native macOS on the requested architecture.');
  }
}

// The release recipe produces one thin, 64-bit Mach-O executable per architecture.
export function checkMachO(bytes, arch) {
  if (bytes.length < 32 || bytes.readUInt32LE(0) !== 0xfeedfacf ||
      bytes.readUInt32LE(4) !== cpus[arch] || bytes.readUInt32LE(12) !== 2) {
    throw new Error(`Expected a thin macOS ${arch} Mach-O executable.`);
  }
}

function hasQuarantine(file) {
  return tool(xattr, [file]).split('\n').includes(quarantine);
}

export function readQuarantine(file, expected) {
  const hex = tool(xattr, ['-px', quarantine, file]).replace(/\s/g, '').toLowerCase();
  // Accept the observed four-field record. Only macOS interprets the flags.
  const raw = Buffer.from(hex, 'hex');
  if (raw.toString('hex') !== hex || !/^(?!0000)[a-f0-9]{4};[a-f0-9]+;[^;\0\r\n]*;[^;\0\r\n]*$/i.test(raw) ||
      (expected !== undefined && expected !== hex)) {
    throw new Error('Missing, invalid or changed macOS quarantine.');
  }
  return hex;
}

// Only mark a new, private staging file. A cache hit must already carry quarantine.
export function quarantineArchive(archive, url) {
  if (!hasQuarantine(archive)) tool('/usr/bin/osascript', ['-l', 'JavaScript', '-', archive, url], markDownload);
  return readQuarantine(archive);
}

export function propagateQuarantine(archive, file, expected) {
  const hex = readQuarantine(archive, expected);
  if (!hasQuarantine(file)) tool(xattr, ['-wx', quarantine, hex, file]);
  readQuarantine(file, hex);
}

// Assess the top-level app. A standalone Mach-O is not an app assessment target.
export function verifyMacExecution(bundle, team, expected) {
  const file = path.join(bundle, 'Contents/MacOS/cf');
  const appMarker = readQuarantine(bundle, expected);
  const marker = readQuarantine(file, expected);
  if (tool('/usr/sbin/spctl', ['--status']) !== 'assessments enabled') {
    throw new Error('Cannot confirm Gatekeeper is enabled. Execution refused.');
  }
  const requirement = 'anchor apple generic and certificate 1[field.1.2.840.113635.100.6.2.6] exists ' +
    'and certificate leaf[field.1.2.840.113635.100.6.1.13] exists ' +
    `and certificate leaf[subject.OU] = "${requireTeamId(team)}" and notarized`;
  tool('/usr/bin/codesign', ['--verify', '--strict', '--all-architectures', '-R=' + requirement, bundle]);
  tool('/usr/sbin/spctl', ['--assess', '--type', 'execute', '--ignore-cache', '--no-cache', bundle]);
  readQuarantine(bundle, appMarker);
  return readQuarantine(file, marker);
}
