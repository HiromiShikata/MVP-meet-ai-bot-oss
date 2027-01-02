import {
  chmodSync,
  closeSync,
  fchmodSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
} from 'fs';
import { open, FileHandle } from 'fs/promises';

export const OWNER_ONLY_DIRECTORY_MODE = 0o700;
export const OWNER_ONLY_FILE_MODE = 0o600;

const permissionBits = (mode: number): number => mode & 0o777;

const assertCurrentUserOwns = (path: string, uid: number): void => {
  if (typeof process.getuid !== 'function') return;
  if (uid !== process.getuid()) {
    throw new Error(`${path} is not owned by the current user`);
  }
};

/**
 * Creates the directory owner-only (umask cannot widen it), tightens an existing
 * directory to owner-only, and verifies the result.
 */
export const ensureOwnerOnlyDirectory = (directory: string): void => {
  mkdirSync(directory, {
    recursive: true,
    mode: OWNER_ONLY_DIRECTORY_MODE,
  });
  const stats = lstatSync(directory);
  if (!stats.isDirectory()) {
    throw new Error(`${directory} is not a directory`);
  }
  assertCurrentUserOwns(directory, stats.uid);
  if (permissionBits(stats.mode) !== OWNER_ONLY_DIRECTORY_MODE) {
    chmodSync(directory, OWNER_ONLY_DIRECTORY_MODE);
  }
  if (permissionBits(lstatSync(directory).mode) !== OWNER_ONLY_DIRECTORY_MODE) {
    throw new Error(`${directory} could not be restricted to owner-only`);
  }
};

const openOwnerOnlyFileSync = (path: string): number => {
  const fd = openSync(path, 'a', OWNER_ONLY_FILE_MODE);
  try {
    fchmodSync(fd, OWNER_ONLY_FILE_MODE);
    if (permissionBits(fstatSync(fd).mode) !== OWNER_ONLY_FILE_MODE) {
      throw new Error(`${path} could not be restricted to owner-only`);
    }
    return fd;
  } catch (error) {
    closeSync(fd);
    throw error;
  }
};

/** Creates the file if missing and restricts it (existing or new) to owner read/write. */
export const prepareOwnerOnlyFileSync = (path: string): void => {
  closeSync(openOwnerOnlyFileSync(path));
};

/** Opens an append-mode handle restricted to owner read/write; caller closes it. */
export const openOwnerOnlyAppendHandle = async (
  path: string,
): Promise<FileHandle> => {
  const handle = await open(path, 'a', OWNER_ONLY_FILE_MODE);
  try {
    await handle.chmod(OWNER_ONLY_FILE_MODE);
    if (permissionBits((await handle.stat()).mode) !== OWNER_ONLY_FILE_MODE) {
      throw new Error(`${path} could not be restricted to owner-only`);
    }
    return handle;
  } catch (error) {
    await handle.close();
    throw error;
  }
};
