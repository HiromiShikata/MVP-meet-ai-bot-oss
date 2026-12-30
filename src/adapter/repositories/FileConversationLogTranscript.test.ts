import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FileConversationLogRepository } from './FileConversationLogRepository';
import { FileTranscriptRepository } from './FileTranscriptRepository';

describe('transcript.txt of a voice-led meeting', () => {
  let directory = '';
  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'transcript-'));
  });
  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });
  const entry = {
    speakerName: 'Guest',
    speakerRole: 'participant' as const,
    atMs: 0,
    recordingOffsetMs: 3_725_000,
    text: '質問です。',
  };

  it('writes one line per utterance and removes it on discard', async () => {
    const repository = new FileConversationLogRepository(directory);
    await repository.append(entry);
    const path = join(directory, 'transcript.txt');
    expect(await readFile(path, 'utf8')).toBe(
      '[1970-01-01T00:00:00.000Z / 01:02:05] Guest: 質問です。\n',
    );
    await repository.discard();
    await expect(stat(path)).rejects.toThrow('ENOENT');
  });

  it('keeps captions out of transcript.txt when utterances provide it', async () => {
    const path = join(directory, 'transcript.txt');
    const repository = new FileTranscriptRepository(
      join(directory, 'stream.jsonl'),
      join(directory, 'stream.txt'),
      path,
      { printUtterances: false, writeCaptionsToTranscript: false },
    );
    repository.writeLine({
      timestamp: '1970-01-01T00:00:00.000Z',
      speaker: 'あなた',
      text: '字幕',
    });
    await repository.close();
    await expect(stat(path)).rejects.toThrow('ENOENT');
    expect(await readFile(join(directory, 'stream.txt'), 'utf8')).toContain(
      '字幕',
    );
  });
});
