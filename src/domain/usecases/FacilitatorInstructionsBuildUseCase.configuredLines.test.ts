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
});
