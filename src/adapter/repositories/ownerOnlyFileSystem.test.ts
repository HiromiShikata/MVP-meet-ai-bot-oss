import {
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import {
  ensureOwnerOnlyDirectory,
  OWNER_ONLY_DIRECTORY_MODE,
  OWNER_ONLY_FILE_MODE,
  prepareOwnerOnlyFileSync,
} from './ownerOnlyFileSystem';

const permissionBits = (path: string): number => statSync(path).mode & 0o777;

describe('ownerOnlyFileSystem', () => {
  it('creates a missing directory as owner-only even when the umask is permissive', () => {
    const root = mkdtempSync(join(tmpdir(), 'owner-only-dir-'));
    const previousUmask = process.umask(0o000);
    try {
      const directory = join(root, 'out');
      ensureOwnerOnlyDirectory(directory);
      expect(permissionBits(directory)).toBe(OWNER_ONLY_DIRECTORY_MODE);
    } finally {
      process.umask(previousUmask);
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('tightens an existing shared directory to owner-only', () => {
    const root = mkdtempSync(join(tmpdir(), 'owner-only-existing-'));
    try {
      const directory = join(root, 'shared');
      mkdirSync(directory);
      chmodSync(directory, 0o777);
      ensureOwnerOnlyDirectory(directory);
      expect(permissionBits(directory)).toBe(OWNER_ONLY_DIRECTORY_MODE);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('refuses a path that is not a directory', () => {
    const root = mkdtempSync(join(tmpdir(), 'owner-only-file-'));
    try {
      const filePath = join(root, 'not-a-dir');
      writeFileSync(filePath, '');
      expect(() => ensureOwnerOnlyDirectory(filePath)).toThrow();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('prepares a new file as owner-only under a permissive umask and restricts an existing file', () => {
    const root = mkdtempSync(join(tmpdir(), 'owner-only-prepare-'));
    const previousUmask = process.umask(0o000);
    try {
      const created = join(root, 'created.jsonl');
      const existing = join(root, 'existing.txt');
      writeFileSync(existing, 'old');
      chmodSync(existing, 0o644);
      prepareOwnerOnlyFileSync(created);
      prepareOwnerOnlyFileSync(existing);
      expect(permissionBits(created)).toBe(OWNER_ONLY_FILE_MODE);
      expect(permissionBits(existing)).toBe(OWNER_ONLY_FILE_MODE);
      expect(lstatSync(existing).isFile()).toBe(true);
    } finally {
      process.umask(previousUmask);
      rmSync(root, { recursive: true, force: true });
    }
  });
});
