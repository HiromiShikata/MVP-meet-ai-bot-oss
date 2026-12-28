import { VoiceConsentRecord } from '../../entities/VoiceConsentRecord';

export interface VoiceConsentRecordRepository {
  append: (record: VoiceConsentRecord) => Promise<void>;
}
