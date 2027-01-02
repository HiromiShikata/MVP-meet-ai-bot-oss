import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'fs';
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

describe('FileConversationLogRepository file permissions', () => {
  it('writes conversation logs owner-only even under a permissive umask and restricts existing files', async () => {
    const outputDirectory = mkdtempSync(join(tmpdir(), 'conversation-perm-'));
    const logPath = join(outputDirectory, 'conversation-log.jsonl');
    const transcriptPath = join(outputDirectory, 'transcript.txt');
    const previousUmask = process.umask(0o000);
    try {
      writeFileSync(transcriptPath, 'old\n');
      chmodSync(transcriptPath, 0o644);
      const repository = new FileConversationLogRepository(outputDirectory);
      await repository.append({
        speakerName: 'Guest Taro',
        speakerRole: 'participant',
        atMs: 1200,
        recordingOffsetMs: 500,
        text: 'はい',
      });
      expect(statSync(logPath).mode & 0o777).toBe(0o600);
      expect(statSync(transcriptPath).mode & 0o777).toBe(0o600);
      await repository.discard();
    } finally {
      process.umask(previousUmask);
      rmSync(outputDirectory, { recursive: true, force: true });
    }
  });
});
