import * as fs from 'fs';
import * as path from 'path';

type PackageLockFile = {
  packages?: Record<string, { version?: string } | undefined>;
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
      required: { major: 15, minor: 0, patch: 20 },
    },
    {
      packagePath: 'node_modules/minimatch',
      required: { major: 11, minor: 0, patch: 31 },
    },
  ])(
    'pins $packagePath in package-lock.json to a patched version',
    ({ packagePath, required }) => {
      const packageName = packagePath.replace(/^node_modules\//, '');
      const packageLockPath = path.join(__dirname, '../package-lock.json');
      const packageLock = JSON.parse(
        fs.readFileSync(packageLockPath, 'utf8'),
      ) as PackageLockFile;
      const lockedVersions = Object.entries(packageLock.packages ?? {})
        .filter(([entryPath]) =>
          entryPath.endsWith(`node_modules/${packageName}`),
        )
        .map(([, entry]) => entry?.version)
        .filter((version): version is string => version !== undefined);
      expect(lockedVersions.length).toBeGreaterThan(0);
      expect({
        packagePath,
        lockedVersions,
        allAtLeastRequiredVersion: lockedVersions.every((lockedVersion) =>
          isAtLeastVersion(lockedVersion, required),
        ),
      }).toEqual({
        packagePath,
        lockedVersions,
        allAtLeastRequiredVersion: true,
      });
    },
  );
});
