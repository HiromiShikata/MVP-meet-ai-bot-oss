import * as fs from 'fs';
import * as path from 'path';

type PackageLockFile = {
  packages?: Record<string, { version?: string } | undefined>;
};

const readHandlebarsVersionFromPackageLock = (): string => {
  const packageLockPath = path.join(__dirname, '../package-lock.json');
  const packageLockContent = fs.readFileSync(packageLockPath, 'utf8');
  const packageLock = JSON.parse(packageLockContent) as PackageLockFile;
  const handlebarsEntry = packageLock.packages?.['node_modules/handlebars'];
  if (!handlebarsEntry || typeof handlebarsEntry.version !== 'string') {
    throw new Error(
      'node_modules/handlebars entry was not found in package-lock.json',
    );
  }
  return handlebarsEntry.version;
};

const parseVersionTuple = (version: string): [number, number, number] => {
  const [major, minor, patch] = version.split('.').map(Number);
  return [major, minor, patch];
};

const isVersionTupleAtLeast = (
  actual: [number, number, number],
  minimum: [number, number, number],
): boolean => {
  for (let index = 0; index < minimum.length; index += 1) {
    if (actual[index] > minimum[index]) {
      return true;
    }
    if (actual[index] < minimum[index]) {
      return false;
    }
  }
  return true;
};

describe('HandlebarsDependencyVersion', () => {
  it('pins node_modules/handlebars in package-lock.json to version >= 4.7.10, the version patching GHSA-8r5x-fm3f-whwj and GHSA-p8wg-vrv2-v86f', () => {
    const pinnedVersion = readHandlebarsVersionFromPackageLock();
    const pinnedVersionTuple = parseVersionTuple(pinnedVersion);
    const minimumPatchedVersionTuple: [number, number, number] = [4, 7, 10];

    expect(
      isVersionTupleAtLeast(pinnedVersionTuple, minimumPatchedVersionTuple),
    ).toBe(true);
  });
});
