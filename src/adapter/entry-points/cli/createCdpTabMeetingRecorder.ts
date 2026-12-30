import { Page } from 'playwright';
import { TranscriptRepository } from '../../../domain/usecases/adapter-interfaces/TranscriptRepository';
import { CdpTabMeetingRecorder } from '../../repositories/CdpTabMeetingRecorder';

export const createCdpTabMeetingRecorder = (input: {
  pageGetter: () => Page | null;
  transcriptRepository: TranscriptRepository;
  voiceConsentEnabled: boolean;
}): CdpTabMeetingRecorder =>
  new CdpTabMeetingRecorder(
    input.pageGetter,
    input.transcriptRepository,
    undefined,
    undefined,
    input.voiceConsentEnabled,
  );
