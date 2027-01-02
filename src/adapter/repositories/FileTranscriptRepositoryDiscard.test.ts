import { existsSync, mkdtempSync, readFileSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { FileTranscriptRepository } from './FileTranscriptRepository';

describe('FileTranscriptRepository.discard', () => {
  it('deletes the transcript files and ignores later writes', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'transcript-discard-'));
    try {
      const paths = {
        jsonl: join(dir, 'a.jsonl'),
        text: join(dir, 'a.txt'),
        transcript: join(dir, 'transcript.txt'),
      };
      const repository = new FileTranscriptRepository(
        paths.jsonl,
        paths.text,
        paths.transcript,
      );
      repository.event('before discard');
      await repository.discard();
      expect(existsSync(paths.jsonl)).toBe(false);
      expect(existsSync(paths.text)).toBe(false);
      expect(existsSync(paths.transcript)).toBe(false);
      repository.event('after discard');
      await repository.close();
      expect(existsSync(paths.text)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('drops every line written while the discard is still running', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'transcript-pending-'));
    try {
      const text = join(dir, 'a.txt');
      const repository = new FileTranscriptRepository(
        join(dir, 'a.jsonl'),
        text,
        join(dir, 'transcript.txt'),
      );
      const discarding = repository.discard();
      repository.event('written after the stop request');
      repository.writeLine({
        timestamp: 't',
        speaker: 'Guest Taro',
        text: 'spoken after the stop request',
      });
      await discarding;
      expect(existsSync(text)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('keeps the file content when not discarded', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'transcript-keep-'));
    try {
      const text = join(dir, 'a.txt');
      const repository = new FileTranscriptRepository(
        join(dir, 'a.jsonl'),
        text,
        join(dir, 'transcript.txt'),
      );
      repository.event('kept');
      await repository.close();
      expect(readFileSync(text, 'utf8')).toContain('kept');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
