// src/helpers/lock.ts — a lock shared by the Playwright workers of one machine (one run).
// Used where tests that run in parallel must not overlap, e.g. while a case measures totals shared by the
// whole environment (Dashboard AR, AR total, pending counters) before and after its own action.
// The lock is a directory (mkdir is atomic) holding the owner's pid; a lock whose owner is gone (killed run) is
// taken over, so a crashed run never blocks the next one.
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** Runs `fn` while holding the lock `name`; waits (polling every 0.5 s) while another worker holds it. Returns fn's result and the wait. */
export async function withLock<T>(name: string, fn: () => Promise<T>): Promise<{ result: T; waitedMs: number }> {
  const dir = path.join(tmpdir(), 'playwright-locks', name);
  const owner = path.join(dir, 'pid');
  await mkdir(path.dirname(dir), { recursive: true });
  const start = Date.now();
  for (;;) {
    try {
      await mkdir(dir);
      await writeFile(owner, String(process.pid));
      break;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      const pid = Number(await readFile(owner, 'utf8').catch(() => ''));
      // No pid yet: the owner is between mkdir and writeFile, wait. A pid that is gone: the owner was killed.
      if (pid && !alive(pid)) await rm(dir, { recursive: true, force: true });
      else await new Promise(r => setTimeout(r, 500));
    }
  }
  const waitedMs = Date.now() - start;
  try {
    return { result: await fn(), waitedMs };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
