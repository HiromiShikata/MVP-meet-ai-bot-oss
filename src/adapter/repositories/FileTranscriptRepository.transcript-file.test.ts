import { mkdtempSync, readFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { FileTranscriptRepository } from './FileTranscriptRepository';

describe('FileTranscriptRepository transcript file', () => {
  it('creates transcript.txt empty and appends caption lines without events', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'meet-transcript-'));
    const transcriptPath = join(directory, 'transcript.txt');
    const repository = new FileTranscriptRepository(
      join(directory, 'meet-stream.jsonl'),
      join(directory, 'meet-stream.txt'),
      transcriptPath,
    );
    expect(readFileSync(transcriptPath, 'utf8')).toBe('');
    repository.event('internal event');
    repository.writeLine({
      timestamp: '2026-07-17T00:00:00.000Z',
      speaker: 'Alice',
      text: 'hello',
    });
    await repository.close();
    expect(readFileSync(transcriptPath, 'utf8')).toBe(
      '[2026-07-17T00:00:00.000Z] Alice: hello\n',
    );
  });
});
