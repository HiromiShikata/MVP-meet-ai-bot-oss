import { mkdtempSync, rmSync, statSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { FileTranscriptRepository } from './FileTranscriptRepository';

describe('FileTranscriptRepository file permissions', () => {
  it('creates transcript files owner-only even under a permissive umask', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'transcript-perm-'));
    const stdoutWrite = jest
      .spyOn(process.stdout, 'write')
      .mockImplementation(() => true);
    const previousUmask = process.umask(0o000);
    try {
      const repository = new FileTranscriptRepository(
        join(directory, 'meet-stream.jsonl'),
        join(directory, 'meet-stream.txt'),
        join(directory, 'transcript.txt'),
        { printUtterances: false },
      );
      repository.writeLine({
        timestamp: '2026-07-17T00:00:00.000Z',
        speaker: 'Guest',
        text: 'private utterance',
      });
      await repository.close();
      for (const name of [
        'meet-stream.jsonl',
        'meet-stream.txt',
        'transcript.txt',
      ]) {
        expect(statSync(join(directory, name)).mode & 0o777).toBe(0o600);
      }
    } finally {
      process.umask(previousUmask);
      stdoutWrite.mockRestore();
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
