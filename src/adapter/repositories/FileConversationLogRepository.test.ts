import { existsSync, mkdtempSync, readFileSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { FileConversationLogRepository } from './FileConversationLogRepository';

describe('FileConversationLogRepository', () => {
  it('B5 writes one JSON object per line to conversation-log.jsonl and discards it idempotently', async () => {
    const outputDirectory = mkdtempSync(join(tmpdir(), 'conversation-log-'));
    const filePath = join(outputDirectory, 'conversation-log.jsonl');
    try {
      const repository = new FileConversationLogRepository(outputDirectory);
      await repository.append({
        speakerName: 'Guest Taro',
        speakerRole: 'participant',
        atMs: 1200,
        recordingOffsetMs: 500,
        text: 'はい',
      });
      await repository.append({
        speakerName: 'Facilitator',
        speakerRole: 'bot',
        atMs: 1500,
        recordingOffsetMs: 800,
        text: '承知しました',
      });
      const lines = readFileSync(filePath, 'utf8').trim().split('\n');
      expect(lines).toHaveLength(2);
      expect(lines.map((line) => JSON.parse(line))).toEqual([
        {
          speakerName: 'Guest Taro',
          speakerRole: 'participant',
          atMs: 1200,
          recordingOffsetMs: 500,
          text: 'はい',
        },
        {
          speakerName: 'Facilitator',
          speakerRole: 'bot',
          atMs: 1500,
          recordingOffsetMs: 800,
          text: '承知しました',
        },
      ]);
      await repository.discard();
      expect(existsSync(filePath)).toBe(false);
      await expect(repository.discard()).resolves.toBeUndefined();
    } finally {
      rmSync(outputDirectory, { recursive: true, force: true });
    }
  });
});
