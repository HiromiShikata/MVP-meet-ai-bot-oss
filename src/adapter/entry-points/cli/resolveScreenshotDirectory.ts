import { resolve } from 'path';

/**
 * Screenshots are opt-in: they are captured only when a screenshot directory is
 * set explicitly (flag or MEET_SCREENSHOT_DIR). Returns null otherwise.
 */
export const resolveScreenshotDirectory = (
  explicitDirectory: string | null | undefined,
): string | null =>
  explicitDirectory && explicitDirectory.trim() !== ''
    ? resolve(explicitDirectory)
    : null;
