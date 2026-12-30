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

describe('DevDependencyMinimumVersions', () => {
  test.each([
    {
      packagePath: 'node_modules/@typescript/native',
      required: { major: 7, minor: 1, patch: 2 },
    },
    {
      packagePath: 'node_modules/typescript',
      required: { major: 6, minor: 0, patch: 2 },
    },
    {
      packagePath: 'node_modules/typescript-eslint',
      required: { major: 8, minor: 79, patch: 0 },
    },
    {
      packagePath: 'node_modules/ignore',
      required: { major: 7, minor: 0, patch: 18 },
    },
    {
      packagePath: 'node_modules/playwright',
      required: { major: 1, minor: 66, patch: 1 },
    },
    {
      packagePath: 'node_modules/globals',
      required: { major: 17, minor: 15, patch: 1 },
    },
    {
      packagePath: 'node_modules/prettier',
      required: { major: 3, minor: 10, patch: 3 },
    },
    {
      packagePath: 'node_modules/ts-jest',
      required: { major: 29, minor: 4, patch: 16 },
    },
  ])(
    'pins $packagePath in package-lock.json to at least the required version',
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

const readAllLockedVersions = (packageName: string): string[] => {
  const packageLockPath = path.join(__dirname, '../package-lock.json');
  const packageLock = JSON.parse(
    fs.readFileSync(packageLockPath, 'utf8'),
  ) as PackageLockFile;
  const versions = Object.entries(packageLock.packages ?? {})
    .filter(([packagePath]) =>
      packagePath.endsWith(`node_modules/${packageName}`),
    )
    .map(([, entry]) => entry?.version)
    .filter((version): version is string => version !== undefined);
  if (versions.length === 0) {
    throw new Error(`package-lock.json has no entry for "${packageName}"`);
  }
  return versions;
};

describe('TransitiveDependencyMinimumVersions', () => {
  test.each([
    {
      packagePath: 'node_modules/path-scurry',
      required: { major: 4, minor: 1, patch: 8 },
    },
    {
      packagePath: 'node_modules/ts-api-utils',
      required: { major: 2, minor: 5, patch: 1 },
    },
    {
      packagePath: 'node_modules/glob',
      required: { major: 15, minor: 0, patch: 20 },
    },
    {
      packagePath: 'node_modules/minimatch',
      required: { major: 11, minor: 0, patch: 31 },
    },
    {
      packagePath: 'node_modules/@isaacs/nonrecursive-glob-match',
      required: { major: 1, minor: 1, patch: 14 },
    },
  ])(
    'pins every $packagePath entry in package-lock.json to at least the required version',
    ({ packagePath, required }) => {
      const packageName = packagePath.replace(/^node_modules\//, '');
      const lockedVersions = readAllLockedVersions(packageName);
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
