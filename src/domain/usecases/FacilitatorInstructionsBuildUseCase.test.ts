import { FacilitatorConfig } from '../entities/FacilitatorConfig';
import { buildFacilitatorInstructions } from './FacilitatorInstructionsBuildUseCase';

const config: FacilitatorConfig = {
  facilitatorName: 'Facilitator',
  companyName: 'テスト株式会社',
  meetingStartAtMs: 0,
  meetingEndAtMs: 1,
  greetingText: '',
  closingText: '',
  agenda: [],
  timeAnnouncementMinutesBeforeEnd: [10, 5],
  botSpeakerName: 'Facilitator',
  internalSpeakerNames: ['Example Host'],
  externalSpeakerNames: ['Guest Taro'],
};

describe('buildFacilitatorInstructions', () => {
  it.each([
    [
      'with configuration',
      config,
      ['テスト株式会社', 'Facilitator', 'ロボット'],
    ],
    ['without configuration', null, ['ロボット']],
  ])(
    '%s names only the configured identity and answers the robot question',
    (_label, input, expected) => {
      const text = buildFacilitatorInstructions(input);
      for (const part of expected) expect(text).toContain(part);
      expect(text).toContain('ロボットかと聞かれたら');
      expect(text).not.toContain('Example Assistant');
    },
  );

  it('never embeds a name when no configuration is given', () => {
    expect(buildFacilitatorInstructions(null)).not.toContain('テスト株式会社');
  });
});
