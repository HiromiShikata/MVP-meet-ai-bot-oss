import type { FacilitatorConfig } from '../entities/FacilitatorConfig';
import { buildFacilitatorInstructions } from './FacilitatorInstructionsBuildUseCase';

const config: FacilitatorConfig = {
  facilitatorName: 'Facilitator',
  companyName: 'Example Company',
  meetingStartAtMs: 0,
  meetingEndAtMs: 60_000,
  greetingText: 'greeting',
  closingText: 'closing',
  agenda: [],
  timeAnnouncementMinutesBeforeEnd: [10, 5],
  botSpeakerName: 'Facilitator',
  internalSpeakerNames: ['Example Host'],
  externalSpeakerNames: ['Example Guest'],
  spokenLines: { askedIfRobot: 'configured robot answer' },
};

describe('buildFacilitatorInstructions configured lines', () => {
  it('quotes the configured robot answer in the session instructions', () => {
    const instructions = buildFacilitatorInstructions(config);

    expect(instructions).toContain('configured robot answer');
    expect(instructions).not.toContain('はい、ロボットです');
  });

  it('quotes a configured robot answer containing replacement patterns literally', () => {
    const answer = "cost $& and $' end";
    const instructions = buildFacilitatorInstructions({
      ...config,
      spokenLines: { askedIfRobot: answer },
    });

    expect(instructions).toContain(`「${answer}」`);
    expect(instructions).not.toContain('はい、ロボットです');
  });

  it('keeps the default robot answer when no configured line exists', () => {
    expect(
      buildFacilitatorInstructions({ ...config, spokenLines: {} }),
    ).toContain('はい、ロボットです');
  });

  it.each([
    ['with configuration', config],
    ['without configuration', null],
  ])(
    'asks for fast, flat, plain Japanese speech and the 議事録 reading (%s)',
    (_label, input) => {
      const instructions = buildFacilitatorInstructions(input);

      expect(instructions).toContain(
        '標準語で、会社員が社内の会議で同僚に話すときの早口で話してください。',
      );
      expect(instructions).toContain(
        '一秒に八拍くらいの速さで、文の間を空けず、抑揚は控えめで平らにします。',
      );
      expect(instructions).toContain(
        'ナレーションやアナウンス、接客のような、丁寧に聞かせる読み方はしません。',
      );
      expect(instructions).toContain(
        '「議事録」は「ぎじろく」と読んでください。',
      );
    },
  );

  it('includes the custom voice description only when the config has one', () => {
    const description = 'A calm, slightly low Japanese female voice.';

    expect(
      buildFacilitatorInstructions({
        ...config,
        voice: 'voice_abc123',
        voiceDescription: description,
      }),
    ).toContain(description);
    expect(
      buildFacilitatorInstructions({ ...config, voice: 'cedar' }),
    ).not.toContain(description);
  });
});
