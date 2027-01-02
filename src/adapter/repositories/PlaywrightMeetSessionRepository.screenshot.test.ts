import { mkdtempSync, rmSync, statSync, writeFileSync, chmodSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { Page } from 'playwright';
import { PlaywrightMeetSessionRepository } from './PlaywrightMeetSessionRepository';

type ScreenshotRepository = {
  page: Page | undefined;
  screenshot: (name: string) => Promise<void>;
};

const createRepository = (
  screenshotDir: string | null,
  page: Partial<Page>,
): ScreenshotRepository => {
  const repository = new PlaywrightMeetSessionRepository(
    {} as never,
    {} as never,
    { read: () => null },
    { headful: false, screenshotDir },
  ) as unknown as ScreenshotRepository;
  repository.page = page as Page;
  return repository;
};

describe('PlaywrightMeetSessionRepository screenshots', () => {
  it('does not capture anything when screenshots are not opted in', async () => {
    const screenshot = jest.fn();
    const repository = createRepository(null, { screenshot } as never);
    await repository.screenshot('01-prejoin-initial');
    expect(screenshot).not.toHaveBeenCalled();
  });

  it('captures into an owner-only directory and restricts the image to owner read/write', async () => {
    const root = mkdtempSync(join(tmpdir(), 'meet-shot-'));
    try {
      const directory = join(root, 'shots');
      const screenshot = jest.fn(async ({ path }: { path: string }) => {
        writeFileSync(path, 'png');
        chmodSync(path, 0o644);
      });
      const repository = createRepository(directory, { screenshot } as never);
      await repository.screenshot('02-prejoin-ready');
      expect(screenshot).toHaveBeenCalledTimes(1);
      const [{ path }] = screenshot.mock.calls[0] as [{ path: string }];
      expect(path).toBe(join(directory, '02-prejoin-ready.png'));
      expect(statSync(directory).mode & 0o777).toBe(0o700);
      expect(statSync(path).mode & 0o777).toBe(0o600);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
