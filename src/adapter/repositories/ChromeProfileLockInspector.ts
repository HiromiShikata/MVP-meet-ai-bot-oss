import { lstatSync, readlinkSync, rmSync, readFileSync } from 'fs';
import { join } from 'path';
import process from 'process';

const lockNames = ['SingletonLock', 'SingletonSocket', 'SingletonCookie'];

export const releaseStaleChromeProfileLocks = (
  profileDir: string,
): string[] => {
  const lockPath = join(profileDir, 'SingletonLock');
  let lockStat;
  try {
    lockStat = lstatSync(lockPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw error;
    }
  }

  let inUse = false;
  if (lockStat?.isSymbolicLink()) {
    const target = readlinkSync(lockPath);
    const pidMatch = target.match(/-(\d+)$/);
    if (pidMatch) {
      const pid = Number(pidMatch[1]);
      let processIsInspectable = false;
      try {
        process.kill(pid, 0);
        processIsInspectable = true;
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === 'EPERM') {
          processIsInspectable = true;
        } else if (code !== 'ESRCH') {
          throw error;
        }
      }
      if (processIsInspectable) {
        inUse = readFileSync(`/proc/${pid}/cmdline`, 'utf8').includes(
          profileDir,
        );
      }
      if (inUse) {
        throw new Error(`Chrome profile is already in use by pid ${pid}`);
      }
    }
  }

  const removed: string[] = [];
  const failures: string[] = [];
  for (const lockName of lockNames) {
    const entryPath = join(profileDir, lockName);
    try {
      lstatSync(entryPath);
      rmSync(entryPath, { force: true });
      removed.push(lockName);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        continue;
      }
      const cause = error instanceof Error ? error.message : String(error);
      failures.push(`${lockName}: ${cause}`);
    }
  }
  if (failures.length > 0) {
    throw new Error(
      `Could not remove stale profile lock ${failures.join('; ')}`,
    );
  }
  return removed;
};
