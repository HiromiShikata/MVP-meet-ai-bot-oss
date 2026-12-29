import { appendFile, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { VoiceConsentRecord } from '../../domain/entities/VoiceConsentRecord';
import { VoiceConsentRecordRepository } from '../../domain/usecases/adapter-interfaces/VoiceConsentRecordRepository';

export class FileVoiceConsentRecordRepository implements VoiceConsentRecordRepository {
  constructor(readonly filePath: string) {}

  append = async (record: VoiceConsentRecord): Promise<void> => {
    await mkdir(dirname(this.filePath), { recursive: true });
    const state = Object.fromEntries(
      Object.entries(record.state).filter(([key]) => key !== 'utterance'),
    );
    await appendFile(
      this.filePath,
      `${JSON.stringify({ ...record, state })}\n`,
      {
        encoding: 'utf8',
        mode: 0o600,
      },
    );
  };
}
