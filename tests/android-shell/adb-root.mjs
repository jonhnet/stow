import { execFileSync } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

// Rooting restarts adbd and can close its own command connection. Observe the
// resulting UID instead of treating a successful command as a readiness signal.
export async function rootAndWait(adb, { timeout = 30000, now = Date.now, pause = sleep } = {}) {
  const deadline = now() + timeout;
  let last = 'root has not been verified';
  do {
    try {
      const uid = adb('shell', 'id', '-u');
      if (uid === '0') return;
      if (uid !== '2000') throw new Error(`Unexpected emulator shell UID: ${uid}`);
      last = adb('root');
      if (/cannot|not allowed/i.test(last)) throw new Error(last);
    } catch (error) {
      last = String(error.stderr ?? error.message);
      // These transport errors are expected while adbd restarts. Permissions,
      // unsupported images, missing tools, and other failures must still fail.
      if (!/unable to connect for root: closed|device offline|device 'emulator-\d+' not found|error: closed/.test(last)) throw error;
    }
    if (now() >= deadline) break;
    await pause(250);
  } while (now() < deadline);
  throw new Error(`Emulator did not become root within ${timeout}ms: ${last}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const serial = process.argv[2];
  if (!/^emulator-\d+$/.test(serial ?? '')) throw new Error('Supply an isolated emulator serial.');
  await rootAndWait((...args) => execFileSync('adb', ['-s', serial, ...args], { encoding: 'utf8', timeout: 10000, stdio: ['ignore', 'pipe', 'pipe'] }).trim());
}
