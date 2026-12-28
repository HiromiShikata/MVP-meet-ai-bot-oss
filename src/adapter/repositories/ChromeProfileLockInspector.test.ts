import {
  lstatSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'fs';
import { hostname, tmpdir } from 'os';
import { join } from 'path';
import { ChildProcess, spawn } from 'child_process';
import { releaseStaleChromeProfileLocks } from './ChromeProfileLockInspector';

// spawn() returns before the child has exec'd, so its /proc cmdline still
// shows the parent's arguments. Wait until it shows the profile directory.
const waitForCommandLineToContain = async (
  pid: number | undefined,
  text: string,
): Promise<void> => {
  const deadline = Date.now() + 3000;
  for (;;) {
    if (pid !== undefined) {
      try {
        if (readFileSync(`/proc/${pid}/cmdline`, 'utf8').includes(text)) return;
      } catch {
        // The process may not have exec'd yet; retry until the deadline.
      }
    }
    if (Date.now() > deadline) {
      throw new Error(`Process ${pid} did not expose ${text} in its cmdline.`);
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
};

describe('releaseStaleChromeProfileLocks', () => {
  const temporaryDirectories: string[] = [];
  const children: ChildProcess[] = [];

  afterEach(() => {
    for (const child of children.splice(0)) {
      child.kill('SIGTERM');
    }
    for (const directory of temporaryDirectories.splice(0)) {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  const createProfile = () => {
    const profileDir = mkdtempSync(join(tmpdir(), 'chrome-profile-lock-'));
    temporaryDirectories.push(profileDir);
    return profileDir;
  };

  const createLocks = (profileDir: string, lockTarget: string) => {
    symlinkSync(lockTarget, join(profileDir, 'SingletonLock'));
    writeFileSync(join(profileDir, 'SingletonSocket'), 'socket');
    writeFileSync(join(profileDir, 'SingletonCookie'), 'cookie');
  };

  const lockEntryExists = (profileDir: string, name: string) => {
    try {
      lstatSync(join(profileDir, name));
      return true;
    } catch {
      return false;
    }
  };

  it('returns no names when no Chrome lock entry exists', () => {
    expect(releaseStaleChromeProfileLocks(createProfile())).toEqual([]);
  });

  it('propagates an error when the profile directory cannot be inspected', () => {
    const containingDirectory = createProfile();
    const profileFile = join(containingDirectory, 'profile');
    writeFileSync(profileFile, 'not a directory');

    expect(() =>
      releaseStaleChromeProfileLocks(join(profileFile, 'profile')),
    ).toThrow(expect.objectContaining({ code: 'ENOTDIR' }));
  });

  it('rejects a live Chrome process using the profile without removing locks', async () => {
    const profileDir = createProfile();
    const child = spawn(
      process.execPath,
      ['-e', 'setTimeout(()=>{},60000)', '--', `--user-data-dir=${profileDir}`],
      { stdio: 'ignore' },
    );
    children.push(child);
    await waitForCommandLineToContain(child.pid, profileDir);
    createLocks(profileDir, `${hostname()}-${child.pid}`);

    expect(() => releaseStaleChromeProfileLocks(profileDir)).toThrow(
      new RegExp(`already in use.*${child.pid}`),
    );
    expect(lockEntryExists(profileDir, 'SingletonLock')).toBe(true);
    expect(lockEntryExists(profileDir, 'SingletonSocket')).toBe(true);
    expect(lockEntryExists(profileDir, 'SingletonCookie')).toBe(true);
    expect(readdirSync(profileDir).sort()).toEqual([
      'SingletonCookie',
      'SingletonLock',
      'SingletonSocket',
    ]);
  }, 30000);

  it('removes socket and cookie locks when SingletonLock is absent', () => {
    const profileDir = createProfile();
    writeFileSync(join(profileDir, 'SingletonSocket'), 'socket');
    writeFileSync(join(profileDir, 'SingletonCookie'), 'cookie');

    expect(releaseStaleChromeProfileLocks(profileDir)).toEqual([
      'SingletonSocket',
      'SingletonCookie',
    ]);
  });

  it('removes every stale lock in the specified order', async () => {
    const profileDir = createProfile();
    const child = spawn(process.execPath, ['-e', 'process.exit(0)'], {
      stdio: 'ignore',
    });
    await new Promise<void>((resolve) => child.once('exit', () => resolve()));
    createLocks(profileDir, `${hostname()}-${child.pid}`);

    expect(releaseStaleChromeProfileLocks(profileDir)).toEqual([
      'SingletonLock',
      'SingletonSocket',
      'SingletonCookie',
    ]);
    expect(lockEntryExists(profileDir, 'SingletonLock')).toBe(false);
    expect(lockEntryExists(profileDir, 'SingletonSocket')).toBe(false);
    expect(lockEntryExists(profileDir, 'SingletonCookie')).toBe(false);
  }, 30000);

  it.each([
    { name: 'an unparsable target', target: 'not-a-pid' },
    { name: 'a non-symlink lock entry', target: null },
  ])('removes all locks for $name', ({ target }) => {
    const profileDir = createProfile();
    if (target === null) {
      writeFileSync(join(profileDir, 'SingletonLock'), 'regular file');
    } else {
      createLocks(profileDir, target);
    }
    if (target === null) {
      writeFileSync(join(profileDir, 'SingletonSocket'), 'socket');
      writeFileSync(join(profileDir, 'SingletonCookie'), 'cookie');
    }

    expect(releaseStaleChromeProfileLocks(profileDir)).toEqual([
      'SingletonLock',
      'SingletonSocket',
      'SingletonCookie',
    ]);
  });

  it('handles a dangling SingletonLock symlink while removing all lock entries', () => {
    const profileDir = createProfile();
    createLocks(profileDir, `${hostname()}-999999999`);

    expect(lstatSync(join(profileDir, 'SingletonLock')).isSymbolicLink()).toBe(
      true,
    );
    expect(readFileSync(join(profileDir, 'SingletonSocket'), 'utf8')).toBe(
      'socket',
    );
    expect(releaseStaleChromeProfileLocks(profileDir)).toEqual([
      'SingletonLock',
      'SingletonSocket',
      'SingletonCookie',
    ]);
  });

  it('propagates an unexpected pid probe error without removing lock entries', () => {
    const profileDir = createProfile();
    createLocks(profileDir, `${hostname()}-99999999999999999999`);

    expect(() => releaseStaleChromeProfileLocks(profileDir)).toThrow();
    expect(lockEntryExists(profileDir, 'SingletonLock')).toBe(true);
    expect(lockEntryExists(profileDir, 'SingletonSocket')).toBe(true);
    expect(lockEntryExists(profileDir, 'SingletonCookie')).toBe(true);
  });

  it('removes locks for a live but unsignalable pid with an unrelated command line', () => {
    const profileDir = createProfile();
    createLocks(profileDir, `${hostname()}-1`);

    expect(releaseStaleChromeProfileLocks(profileDir)).toEqual([
      'SingletonLock',
      'SingletonSocket',
      'SingletonCookie',
    ]);
  });

  it('reports a failed removal after attempting every stale lock entry', () => {
    const profileDir = createProfile();
    symlinkSync(`${hostname()}-999999999`, join(profileDir, 'SingletonLock'));
    writeFileSync(join(profileDir, 'SingletonSocket'), 'socket');
    const cookieDir = join(profileDir, 'SingletonCookie');
    const cookieFile = join(cookieDir, 'cookie');
    mkdirSync(cookieDir);
    writeFileSync(cookieFile, 'cookie');

    expect(() => releaseStaleChromeProfileLocks(profileDir)).toThrow(
      /Could not remove stale profile lock.*SingletonCookie.*(?:directory|EISDIR)/,
    );
    expect(lockEntryExists(profileDir, 'SingletonLock')).toBe(false);
    expect(lockEntryExists(profileDir, 'SingletonSocket')).toBe(false);
    expect(lockEntryExists(profileDir, 'SingletonCookie')).toBe(true);
  });
});
