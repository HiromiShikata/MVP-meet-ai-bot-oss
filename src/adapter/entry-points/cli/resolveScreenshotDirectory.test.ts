import { resolve } from 'path';
import { resolveScreenshotDirectory } from './resolveScreenshotDirectory';

describe('resolveScreenshotDirectory', () => {
  it('returns null unless a screenshot directory is set explicitly', () => {
    expect(resolveScreenshotDirectory(undefined)).toBeNull();
    expect(resolveScreenshotDirectory(null)).toBeNull();
    expect(resolveScreenshotDirectory('')).toBeNull();
    expect(resolveScreenshotDirectory('   ')).toBeNull();
  });

  it('opts in and resolves the explicit directory', () => {
    expect(resolveScreenshotDirectory('shots')).toBe(resolve('shots'));
  });
});
