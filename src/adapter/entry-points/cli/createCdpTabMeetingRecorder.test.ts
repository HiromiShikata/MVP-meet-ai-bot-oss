import { Page } from 'playwright';
import { TranscriptRepository } from '../../../domain/usecases/adapter-interfaces/TranscriptRepository';
import { createCdpTabMeetingRecorder } from './createCdpTabMeetingRecorder';

describe('createCdpTabMeetingRecorder', () => {
  test.each([true, false])(
    'creates a recorder with voice consent setting %s',
    (voiceConsentEnabled) => {
      const page = {} as Page;
      const transcriptRepository = {} as TranscriptRepository;

      const recorder = createCdpTabMeetingRecorder({
        pageGetter: () => page,
        transcriptRepository,
        voiceConsentEnabled,
      });

      expect(recorder.rejectsWithoutRemoteAudio).toBe(voiceConsentEnabled);
      expect(recorder.pageGetter()).toBe(page);
      expect(recorder.transcriptRepository).toBe(transcriptRepository);
    },
  );
});
