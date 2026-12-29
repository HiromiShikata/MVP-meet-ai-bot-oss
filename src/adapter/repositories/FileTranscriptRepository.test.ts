import { mkdtempSync, readFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { FileTranscriptRepository } from './FileTranscriptRepository';

describe('FileTranscriptRepository', () => {
  it('writes transcript files without emitting utterances when printing is disabled', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'meet-transcript-silent-'));
    const stdoutWrite = jest
      .spyOn(process.stdout, 'write')
      .mockImplementation(() => true);
    const stderrWrite = jest
      .spyOn(process.stderr, 'write')
      .mockImplementation(() => true);
    const consoleLog = jest
      .spyOn(console, 'log')
      .mockImplementation(() => undefined);
    const consoleError = jest
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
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

      expect(readFileSync(join(directory, 'transcript.txt'), 'utf8')).toContain(
        'private utterance',
      );
      expect(stdoutWrite).not.toHaveBeenCalled();
      expect(stderrWrite).not.toHaveBeenCalled();
      expect(consoleLog).not.toHaveBeenCalled();
      expect(consoleError).not.toHaveBeenCalled();
    } finally {
      stdoutWrite.mockRestore();
      stderrWrite.mockRestore();
      consoleLog.mockRestore();
      consoleError.mockRestore();
    }
  });

  it('appends across repository instances without truncating', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'meet-transcript-'));
    const jsonlPath = join(directory, 'meet-stream.jsonl');
    const textPath = join(directory, 'meet-stream.txt');
    const transcriptPath = join(directory, 'transcript.txt');

    const first = new FileTranscriptRepository(
      jsonlPath,
      textPath,
      transcriptPath,
    );
    first.writeLine({
      timestamp: '2026-07-17T00:00:00.000Z',
      speaker: 'Alice',
      text: 'first line',
    });
    await first.close();

    const second = new FileTranscriptRepository(
      jsonlPath,
      textPath,
      transcriptPath,
    );
    second.writeLine({
      timestamp: '2026-07-17T00:00:01.000Z',
      speaker: 'Bob',
      text: 'second line',
    });
    await second.close();

    const jsonlLines = readFileSync(jsonlPath, 'utf8').trim().split('\n');
    expect(jsonlLines).toHaveLength(2);
    expect(JSON.parse(jsonlLines[0]).text).toBe('first line');
    expect(JSON.parse(jsonlLines[1]).text).toBe('second line');

    const textContent = readFileSync(textPath, 'utf8');
    expect(textContent).toContain('Alice: first line');
    expect(textContent).toContain('Bob: second line');
  });
});
