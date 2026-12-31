import type { FacilitatorConfig } from '../entities/FacilitatorConfig';
import { FacilitationRunUseCase } from './FacilitationRunUseCase';

const baseConfig: FacilitatorConfig = {
  facilitatorName: 'Facilitator',
  companyName: 'Example Company',
  meetingStartAtMs: 0,
  meetingEndAtMs: 30 * 60_000,
  greetingText: 'greeting',
  closingText: 'closing',
  agenda: [],
  timeAnnouncementMinutesBeforeEnd: [10, 5],
  botSpeakerName: 'Facilitator',
  internalSpeakerNames: ['Example Host'],
  externalSpeakerNames: ['Example Guest'],
};

const runAt = async (config: FacilitatorConfig, nowMs: number) => {
  const spoken: string[] = [];
  const useCase = new FacilitationRunUseCase({
    config,
    speak: async (text) => {
      spoken.push(text);
    },
    log: () => undefined,
  });
  await useCase.tick(nowMs);
  return spoken;
};

describe('FacilitationRunUseCase configured time lines', () => {
  it.each([
    [10, ['configured ten-minute announcement']],
    [5, ['configured five-minute announcement']],
  ])(
    'speaks the configured line at %s minutes remaining',
    async (minutes, texts) => {
      await expect(
        runAt(
          {
            ...baseConfig,
            timeAnnouncementMinutesBeforeEnd: [minutes],
            spokenLines: {
              timeRemaining: 'configured ten-minute announcement',
              wrapUp: 'configured five-minute announcement',
            },
          },
          (30 - minutes) * 60_000,
        ),
      ).resolves.toEqual(texts);
    },
  );

  it.each([
    [10, 'お時間まで残り約10分です。'],
    [5, 'お時間まで残り約5分です。'],
  ])(
    'uses the default at %s minutes when that line is blank or missing',
    async (minutes, text) => {
      await expect(
        runAt(
          {
            ...baseConfig,
            timeAnnouncementMinutesBeforeEnd: [minutes],
            spokenLines: minutes === 10 ? { timeRemaining: '   ' } : {},
          },
          (30 - minutes) * 60_000,
        ),
      ).resolves.toEqual([text]);
    },
  );

  it('uses the default announcement for a non-special remaining time', async () => {
    await expect(
      runAt(
        {
          ...baseConfig,
          timeAnnouncementMinutesBeforeEnd: [11],
          spokenLines: {
            timeRemaining: 'configured ten-minute announcement',
            wrapUp: 'configured five-minute announcement',
          },
        },
        19 * 60_000,
      ),
    ).resolves.toEqual(['お時間まで残り約11分です。']);
  });
});
