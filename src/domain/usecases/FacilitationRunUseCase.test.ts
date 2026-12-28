import {
  FACILITATION_QUIET_MS,
  FacilitationRunUseCase,
  isAgendaHandOffRequest,
  waitUntilFacilitatorStart,
} from './FacilitationRunUseCase';
import { FacilitatorConfig } from '../entities/FacilitatorConfig';

const config: FacilitatorConfig = {
  facilitatorName: 'Facilitator',
  companyName: 'テスト株式会社',
  meetingStartAtMs: 0,
  meetingEndAtMs: 30 * 60000,
  greetingText: 'greeting',
  closingText: 'closing',
  agenda: [{ title: 'a', handOffText: 'handoff-a' }],
  timeAnnouncementMinutesBeforeEnd: [10, 5],
  botSpeakerName: 'Facilitator',
  internalSpeakerNames: ['Example Host'],
  externalSpeakerNames: ['Guest Taro'],
};

const build = () => {
  const spoken: string[] = [];
  const useCase = new FacilitationRunUseCase({
    config,
    speak: async (text) => {
      spoken.push(text);
    },
    log: () => undefined,
  });
  return { useCase, spoken };
};

describe('FacilitationRunUseCase', () => {
  it('returns the greeting only once', () => {
    const { useCase } = build();
    expect(useCase.greet()).toBe('greeting');
    expect(useCase.greet()).toBeNull();
  });

  it('holds lines back while a participant is speaking and speaks them after a quiet period', async () => {
    const { useCase, spoken } = build();
    const dueAt = 20 * 60000;
    useCase.onSpeechActivity(dueAt);
    await useCase.tick(dueAt);
    expect(spoken).toEqual([]);
    await useCase.tick(dueAt + FACILITATION_QUIET_MS - 1);
    expect(spoken).toEqual([]);
    await useCase.tick(dueAt + FACILITATION_QUIET_MS);
    expect(spoken).toEqual(['お時間まで残り約10分です。']);
  });

  it('speaks each due time announcement once, after the previous one is spoken', async () => {
    const { useCase, spoken } = build();
    useCase.onSpeechActivity(0);
    await useCase.tick(20 * 60000);
    expect(spoken).toEqual(['お時間まで残り約10分です。']);
    await useCase.tick(25 * 60000);
    expect(spoken).toEqual([
      'お時間まで残り約10分です。',
      'お時間まで残り約5分です。',
    ]);
    await useCase.tick(25 * 60000 + 1);
    expect(spoken).toHaveLength(2);
  });

  it('hands off the agenda item once per request and then nothing when the agenda is finished', () => {
    const { useCase } = build();
    useCase.onUtterance('次の議題へ');
    useCase.onUtterance('次へ');
    expect(isAgendaHandOffRequest('次へ')).toBe(true);
    expect(isAgendaHandOffRequest('今日は暑いです')).toBe(false);
  });

  it('speaks nothing after stop', async () => {
    const { useCase, spoken } = build();
    useCase.stop();
    await useCase.tick(30 * 60000 + 1);
    expect(spoken).toEqual([]);
    expect(useCase.greet()).toBeNull();
  });
});

describe('waitUntilFacilitatorStart', () => {
  it('returns true at the start time and false when stopped first', async () => {
    let nowMs = 0;
    await expect(
      waitUntilFacilitatorStart({
        startAtMs: 12000,
        now: () => nowMs,
        sleep: async (ms) => {
          nowMs += ms;
        },
        shouldStop: () => false,
        log: () => undefined,
      }),
    ).resolves.toBe(true);
    expect(nowMs).toBe(12000);
    await expect(
      waitUntilFacilitatorStart({
        startAtMs: 60000,
        now: () => 0,
        sleep: async () => undefined,
        shouldStop: () => true,
        log: () => undefined,
      }),
    ).resolves.toBe(false);
  });
});
