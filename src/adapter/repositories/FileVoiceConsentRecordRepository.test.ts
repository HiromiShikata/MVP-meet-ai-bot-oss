import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FileVoiceConsentRecordRepository } from './FileVoiceConsentRecordRepository';

describe('FileVoiceConsentRecordRepository', () => {
  it('appends one JSON line per voice consent record', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'voice-consent-'));
    try {
      const repository = new FileVoiceConsentRecordRepository(
        join(directory, 'voice-consent.jsonl'),
      );
      await repository.append({
        question: 'recording-and-transcription',
        state: { phase: 'asking', askedAtMs: 10, askCount: 1 },
        recordedAtMs: 10,
        participant: null,
        speakerName: null,
      });
      await repository.append({
        question: 'recording-and-transcription',
        state: { phase: 'granted', decidedAtMs: 20, utterance: 'はい' },
        recordedAtMs: 20,
        participant: null,
        speakerName: null,
      });
      expect(
        (await readFile(join(directory, 'voice-consent.jsonl'), 'utf8'))
          .split('\n')
          .filter(Boolean),
      ).toEqual([
        JSON.stringify({
          question: 'recording-and-transcription',
          state: { phase: 'asking', askedAtMs: 10, askCount: 1 },
          recordedAtMs: 10,
          participant: null,
          speakerName: null,
        }),
        JSON.stringify({
          question: 'recording-and-transcription',
          state: { phase: 'granted', decidedAtMs: 20, utterance: 'はい' },
          recordedAtMs: 20,
          participant: null,
          speakerName: null,
        }),
      ]);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
