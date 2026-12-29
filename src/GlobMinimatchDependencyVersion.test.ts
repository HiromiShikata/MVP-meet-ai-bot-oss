import * as fs from 'fs';
import * as path from 'path';

type PackageLockFile = {
  packages?: Record<string, { version?: string } | undefined>;
};

const readLockedVersion = (packagePath: string): string => {
  const packageLockPath = path.join(__dirname, '../package-lock.json');
  const packageLockContent = fs.readFileSync(packageLockPath, 'utf8');
  const packageLock = JSON.parse(packageLockContent) as PackageLockFile;
  const version = packageLock.packages?.[packagePath]?.version;
  if (version === undefined) {
    throw new Error(
      `package-lock.json is missing the version for "${packagePath}"`,
    );
  }
  return version;
};

const isAtLeastVersion = (
  version: string,
  required: { major: number; minor: number; patch: number },
): boolean => {
  const [major, minor, patch] = version.split('.').map(Number);
  return (
    major > required.major ||
    (major === required.major && minor > required.minor) ||
    (major === required.major &&
      minor === required.minor &&
      patch >= required.patch)
  );
};

describe('GlobMinimatchDependencyVersion', () => {
  test.each([
    {
      packagePath: 'node_modules/glob',
      required: { major: 15, minor: 0, patch: 10 },
    },
    {
      packagePath: 'node_modules/minimatch',
      required: { major: 11, minor: 0, patch: 22 },
    },
  ])(
    'pins $packagePath in package-lock.json to a patched version',
    ({ packagePath, required }) => {
      const lockedVersion = readLockedVersion(packagePath);
      expect({
        packagePath,
        lockedVersion,
        isAtLeastRequiredVersion: isAtLeastVersion(lockedVersion, required),
      }).toEqual({
        packagePath,
        lockedVersion,
        isAtLeastRequiredVersion: true,
      });
    },
  );
});
