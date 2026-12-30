import { Page } from 'playwright';
import { TranscriptRepository } from '../../../domain/usecases/adapter-interfaces/TranscriptRepository';
import { CdpTabMeetingRecorder } from '../../repositories/CdpTabMeetingRecorder';
import { createCdpTabMeetingRecorder } from './createCdpTabMeetingRecorder';

jest.mock('../../repositories/CdpTabMeetingRecorder', () => ({
  CdpTabMeetingRecorder: jest.fn(),
}));

describe('createCdpTabMeetingRecorder', () => {
  it('rejects missing remote audio when voice consent is enabled', () => {
    const page = {} as Page;
    const transcriptRepository = {} as TranscriptRepository;
    createCdpTabMeetingRecorder({
      pageGetter: () => page,
      transcriptRepository,
      voiceConsentEnabled: true,
    });

    expect(CdpTabMeetingRecorder).toHaveBeenCalledWith(
      expect.any(Function),
      transcriptRepository,
      expect.any(Function),
      expect.any(Number),
      true,
    );
  });
});
