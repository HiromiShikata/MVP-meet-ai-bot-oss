import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NodeBotImageFileRepository } from './NodeBotImageFileRepository';

describe('NodeBotImageFileRepository', () => {
  it('reports whether a path exists on the filesystem', () => {
    const temporaryDirectory = mkdtempSync(
      join(tmpdir(), 'node-bot-image-file-repository-'),
    );
    const existingFilePath = join(temporaryDirectory, 'bot.png');
    const missingFilePath = join(temporaryDirectory, 'missing.png');
    writeFileSync(existingFilePath, 'image');

    try {
      const repository = new NodeBotImageFileRepository();

      expect(repository.exists(existingFilePath)).toBe(true);
      expect(repository.exists(missingFilePath)).toBe(false);
    } finally {
      rmSync(temporaryDirectory, { recursive: true, force: true });
    }
  });
});
