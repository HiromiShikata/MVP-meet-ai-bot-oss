import { appendFile, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { VoiceConsentRecord } from '../../domain/entities/VoiceConsentRecord';
import { VoiceConsentRecordRepository } from '../../domain/usecases/adapter-interfaces/VoiceConsentRecordRepository';

export class FileVoiceConsentRecordRepository implements VoiceConsentRecordRepository {
  constructor(readonly filePath: string) {}

  append = async (record: VoiceConsentRecord): Promise<void> => {
    await mkdir(dirname(this.filePath), { recursive: true });
    await appendFile(this.filePath, `${JSON.stringify(record)}\n`, {
      encoding: 'utf8',
      mode: 0o600,
    });
  };
}
