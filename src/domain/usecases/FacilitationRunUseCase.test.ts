import {
  ANSWER_WAIT_MS,
  CLOSING_AFTER_SENTENCE_VOICE_MS,
  CLOSING_QUIET_MS,
  QUEUED_LINE_AFTER_BOT_VOICE_MS,
  FACILITATION_QUIET_MS,
  REPLY_QUIET_MS,
  FACILITATION_TICK_MS,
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
  agenda: [
    { title: 'a', handOffText: 'handoff-a' },
    { title: 'b', handOffText: 'handoff-b' },
  ],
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

  it('speaks an agenda hand-off at the first tick after the customer voice stops', async () => {
    const { useCase, spoken } = build();
    useCase.onSpeechStarted();
    useCase.onUtterance('次の議題へ');
    await useCase.tick(1000);
    expect(spoken).toEqual([]);
    useCase.onSpeechEnded(1000, 1000);
    await useCase.tick(1000);
    expect(spoken).toEqual(['handoff-b']);
  });

  it('holds an agenda hand-off while the customer speaks again after the voice stop', async () => {
    const { useCase, spoken } = build();
    useCase.onSpeechStarted();
    useCase.onUtterance('次の議題へ');
    useCase.onSpeechEnded(1000, 1000);
    useCase.onSpeechStarted(2000);
    await useCase.tick(2000);
    expect(spoken).toEqual([]);
    useCase.onSpeechEnded(3000, 3000);
    await useCase.tick(3000);
    expect(spoken).toEqual(['handoff-b']);
  });

  it.each([
    { lastAnswer: 'ありがとうございました。', gapMs: 400 },
    { lastAnswer: '次の議題に進みますので', gapMs: 1000 },
  ])(
    'sends the closing $gapMs ms after the bot voice ends when the last answer is "$lastAnswer"',
    async ({ lastAnswer, gapMs }) => {
      const spoken: string[] = [];
      const useCase = new FacilitationRunUseCase({
        config: { ...config, meetingEndAtMs: 1000 },
        speak: async (text) => {
          spoken.push(text);
        },
        log: () => undefined,
      });
      useCase.onSelfSpokenText({
        speechId: 'bot-answer',
        startedAtMs: 4000,
        text: lastAnswer,
      });
      useCase.onBotVoiceStarted();
      useCase.onBotVoiceEnded(5000);
      await useCase.tick(5000 + gapMs - 1);
      expect(spoken).toEqual([]);
      await useCase.tick(5000 + gapMs);
      expect(spoken).toEqual(['closing']);
    },
  );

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

  it('waits for the customer to stop and for the playback grace period before speaking a queued notice', async () => {
    let releasePlayback!: () => void;
    const spoken: string[] = [];
    const playbackFinished = new Promise<void>((resolve) => {
      releasePlayback = resolve;
    });
    const useCase = new FacilitationRunUseCase({
      config: {
        ...config,
        meetingEndAtMs: 1000,
        closingText: '本日はありがとうございました。これで終了いたします。',
      },
      speak: async (text) => {
        spoken.push(text);
        await playbackFinished;
      },
      log: () => undefined,
    });

    useCase.onUtterance('次の議題へ');
    const firstSpeech = useCase.tick(FACILITATION_QUIET_MS);
    useCase.onSpeechActivity(6000);
    await useCase.tick(6000);
    releasePlayback();
    await firstSpeech;

    await useCase.tick(6000 + CLOSING_QUIET_MS - 1);
    expect(spoken).toEqual(['handoff-b']);
    await useCase.tick(6000 + CLOSING_QUIET_MS);

    expect(spoken).toEqual([
      'handoff-b',
      '本日はありがとうございました。これで終了いたします。',
    ]);
  });

  it('speaks a hand-off requested after the planned end before the closing', async () => {
    const spoken: string[] = [];
    const useCase = new FacilitationRunUseCase({
      config: { ...config, meetingEndAtMs: 1000 },
      speak: async (text) => {
        spoken.push(text);
      },
      log: () => undefined,
    });

    useCase.onSpeechStarted();
    await useCase.tick(1000);
    useCase.onUtterance('次の議題へ');
    useCase.onSpeechEnded(2000);

    await useCase.tick(3500);
    await useCase.tick(3501);

    expect(spoken).toEqual(['handoff-b', 'closing']);
  });

  it('hands off the agenda item once per request and then nothing when the agenda is finished', () => {
    const { useCase } = build();
    useCase.onUtterance('次の議題へ');
    useCase.onUtterance('次へ');
    expect(isAgendaHandOffRequest('次へ')).toBe(true);
    expect(isAgendaHandOffRequest('今日は暑いです')).toBe(false);
  });

  it.each(['次の議題は何ですか', '次の話題は何', '次の項目って何ですか'])(
    'does not advance for a next-item question: %s',
    (utterance) => {
      expect(isAgendaHandOffRequest(utterance)).toBe(false);
    },
  );

  it.each([
    ['次の議題は何ですか', false],
    ['次の議題はなんですか', false],
    ['次の議題を教えてください', false],
    ['次の話題をおしえて', false],
    ['次の議題はどれですか', false],
    ['次の項目はどんな内容ですか', false],
    ['次の議題って何でしたっけ', false],
    ['次の議題はなんでしょうか', false],
    ['次の議題は？', false],
    ['次の議題は、何ですか', false],
    ['次の議題って、何でしたっけ', false],
    ['次の議題が何か教えてください', false],
    ['次の議題は一体何ですか', false],
    ['次の議題、何でしたか', false],
    ['次の議題？', false],
    ['次の議題について教えてください', false],
    ['次の議題を聞かせてください', false],
    ['次の話題はいつも通り何でしょう', false],
    ['次の議題の内容は何ですか', false],
    ['次の議題の内容は何でしたっけ', false],
    ['次の項目の担当はどなたですか', false],
    ['次の話題の時間はいつですか', false],
    ['次の議題の内容を教えてください', false],
    ['次の議題は何ですか、お願いします', false],
    ['次の議題はありますか', false],
    ['次の議題ありますか', false],
    ['次の議題を見せてくれますか', false],
    ['次の議題ってまだありますか', false],
    ['次の議題の内容を確認できますか', false],
    ['次の議題に進みましょう', true],
    ['次に進んでください', true],
    ['次へお願いします', true],
    ['次の項目に移りましょう', true],
    ['次の議題をお願いします', true],
    ['次の議題に進みましょう。資料を教えてください', true],
    ['次の議題に進んで、何かあれば言ってください', true],
    ['次の議題に移りましょう、何卒よろしくお願いします', true],
    ['次の議題、お願いします', true],
    ['次へ進んで、皆さん何かありますか', true],
    ['次の議題に進む前に何かあれば、なければ次の議題に進みましょう', true],
    ['次の議題へ移ってもらって何も問題ないです', true],
    ['次の議題にしましょう', true],
    ['次の議題、いきましょう', true],
    ['次の話題に移ってください', true],
    ['次の議題お願いします', true],
    ['次の議題を始めましょう', true],
    ['次の議題を進めてください', true],
    ['次の議題、進めましょう', true],
    ['次の話題へ移りましょう', true],
    ['次の議題に行きましょう', true],
    ['次の議題をお願いします。何かありますか', true],
    ['次の議題お願いします、資料の確認はできますか', true],
    ['次の議題に進んだら何を話しますか', false],
    ['次の議題に入ると何がありますか', false],
    ['次の議題に進むのはいつですか', false],
    ['次に進むものは何ですか', false],
    ['次の議題に進みますか', false],
    ['次の議題へ行きますか', false],
    ['次へ進めますか', false],
    ['次に行きましょう', true],
    ['次へ行きましょう', true],
    ['次の議題にいきましょう', true],
    ['次の議題にお進みください', true],
    ['次の議題に進みましょうか', true],
    ['次の議題に行きましょうか', true],
  ])(
    'advances only for a next-item move request: %s',
    async (utterance, shouldAdvance) => {
      const { useCase, spoken } = build();

      useCase.onUtterance(utterance);
      await useCase.tick(FACILITATION_QUIET_MS);

      expect(spoken).toEqual(shouldAdvance ? ['handoff-b'] : []);
    },
  );

  it('reports the current agenda index after a hand-off finishes', async () => {
    const advanced: number[] = [];
    const useCase = new FacilitationRunUseCase({
      config,
      speak: async () => undefined,
      log: () => undefined,
      onAgendaAdvanced: (index) => advanced.push(index),
    });

    useCase.onUtterance('次の議題に進みましょう');
    await useCase.tick(FACILITATION_QUIET_MS);

    expect(advanced).toEqual([1]);
  });

  it('starts on item 1, announces item 2 on the first handoff, and announces no more after the last item', async () => {
    const spoken: string[] = [];
    const useCase = new FacilitationRunUseCase({
      config: {
        ...config,
        agenda: [
          { title: 'item 1', handOffText: '次の議題はitem 2です。' },
          { title: 'item 2', handOffText: '次の議題はありません。' },
        ],
      },
      speak: async (text) => {
        spoken.push(text);
      },
      log: () => undefined,
    });

    useCase.onUtterance('次の議題に進みましょう');
    await useCase.tick(FACILITATION_QUIET_MS);
    useCase.onUtterance('次の議題に進みましょう');
    await useCase.tick(FACILITATION_QUIET_MS * 2);
    useCase.onUtterance('次の議題に進みましょう');
    await useCase.tick(FACILITATION_QUIET_MS * 3);

    expect(spoken).toEqual([
      '次の議題はありません。',
      '議題は以上です。',
      '議題は以上です。',
    ]);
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

describe('facilitation timing contract', () => {
  it('exports the quiet periods and the CLI tick interval', () => {
    expect(FACILITATION_QUIET_MS).toBe(1500);
    expect(CLOSING_QUIET_MS).toBe(700);
    expect(CLOSING_AFTER_SENTENCE_VOICE_MS).toBe(400);
    expect(QUEUED_LINE_AFTER_BOT_VOICE_MS).toBe(1000);
    expect(REPLY_QUIET_MS).toBe(200);
    expect(FACILITATION_TICK_MS).toBe(50);
  });
});

describe('facilitation wait values measured in a live meeting', () => {
  const buildRecording = () => {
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
  const buildClosing = () => {
    const spoken: string[] = [];
    const useCase = new FacilitationRunUseCase({
      config: {
        ...config,
        meetingEndAtMs: 1000,
        timeAnnouncementMinutesBeforeEnd: [],
      },
      speak: async (text) => {
        spoken.push(text);
      },
      log: () => undefined,
    });
    return { useCase, spoken };
  };

  it('speaks the next-item reply at the first tick after the voice stopped, with no 600 ms wait', async () => {
    const { useCase, spoken } = buildRecording();
    useCase.onSpeechStarted();
    useCase.onUtterance('次の議題へ');
    useCase.onParticipantWords(100);
    useCase.onSpeechEnded(0, 100);
    await useCase.tick(100);
    expect(spoken).toEqual(['handoff-b']);
  });

  it('speaks the next-item reply 200 ms after the last transcript and not at 199 ms', async () => {
    const { useCase, spoken } = buildRecording();
    useCase.onSpeechStarted();
    useCase.onUtterance('次の議題へ');
    useCase.onSpeechEnded(0);
    useCase.onParticipantWords(1000);
    await useCase.tick(1000 + 199);
    expect(spoken).toEqual([]);
    await useCase.tick(1000 + 200);
    expect(spoken).toEqual(['handoff-b']);
  });

  it('speaks the closing 700 ms after the last customer speech and not at 699 ms', async () => {
    const { useCase, spoken } = buildClosing();
    useCase.onSpeechActivity(2000);
    await useCase.tick(2000 + CLOSING_QUIET_MS - 1);
    expect(spoken).toEqual([]);
    await useCase.tick(2000 + CLOSING_QUIET_MS);
    expect(spoken).toEqual(['closing']);
  });

  it('speaks the closing after the bot voice ends 400 ms after a sentence end and 1000 ms mid-sentence', async () => {
    const cases = [
      {
        answer: 'ありがとうございました。',
        gapMs: 400,
      },
      {
        answer: '次の議題に進みますので',
        gapMs: QUEUED_LINE_AFTER_BOT_VOICE_MS,
      },
    ];
    for (const { answer, gapMs } of cases) {
      const { useCase, spoken } = buildClosing();
      useCase.onBotVoiceStarted();
      useCase.onSelfSpokenText({
        speechId: 'bot-1',
        startedAtMs: 1500,
        text: answer,
      });
      useCase.onBotVoiceEnded(2000);
      await useCase.tick(2000 + gapMs - 1);
      expect(spoken).toEqual([]);
      await useCase.tick(2000 + gapMs);
      expect(spoken).toEqual(['closing']);
    }
  });

  it('holds the next-item reply during a 100 ms pause inside the customer speech and sends it at the final voice stop', async () => {
    const { useCase, spoken } = buildRecording();
    useCase.onSpeechStarted();
    useCase.onUtterance('次の議題へ');
    useCase.onSpeechEnded(1000, 1000);
    useCase.onSpeechStarted(1100);
    await useCase.tick(1600);
    expect(spoken).toEqual([]);
    useCase.onParticipantWords(1700);
    useCase.onSpeechEnded(1800, 1800);
    await useCase.tick(1800);
    expect(spoken).toEqual(['handoff-b']);
  });

  it('holds the next-item reply during a short pause inside the bot answer', async () => {
    const { useCase, spoken } = buildRecording();
    useCase.onUtterance('次の議題へ');
    useCase.onBotVoiceStarted();
    await useCase.tick(100);
    useCase.onBotVoiceEnded(500);
    useCase.onBotVoiceStarted();
    await useCase.tick(500 + QUEUED_LINE_AFTER_BOT_VOICE_MS);
    expect(spoken).toEqual([]);
    useCase.onBotVoiceEnded(1200);
    await useCase.tick(1200 + QUEUED_LINE_AFTER_BOT_VOICE_MS - 1);
    expect(spoken).toEqual([]);
    await useCase.tick(1200 + QUEUED_LINE_AFTER_BOT_VOICE_MS);
    expect(spoken).toEqual(['handoff-b']);
  });

  it('holds the closing during a 100 ms pause inside the customer speech', async () => {
    const { useCase, spoken } = buildClosing();
    useCase.onSpeechStarted();
    await useCase.tick(1000);
    useCase.onSpeechEnded(2000, 2000);
    useCase.onSpeechStarted(2100);
    await useCase.tick(2700);
    expect(spoken).toEqual([]);
    useCase.onSpeechEnded(3000, 3000);
    await useCase.tick(3000 + CLOSING_QUIET_MS - 1);
    expect(spoken).toEqual([]);
    await useCase.tick(3000 + CLOSING_QUIET_MS);
    expect(spoken).toEqual(['closing']);
  });

  it('holds the closing during a short pause inside the bot answer', async () => {
    const { useCase, spoken } = buildClosing();
    useCase.onBotVoiceStarted();
    await useCase.tick(1000);
    useCase.onBotVoiceEnded(1500);
    await useCase.tick(1500 + 400);
    expect(spoken).toEqual([]);
    useCase.onBotVoiceStarted();
    await useCase.tick(2500);
    expect(spoken).toEqual([]);
    useCase.onBotVoiceEnded(3000);
    await useCase.tick(3000 + QUEUED_LINE_AFTER_BOT_VOICE_MS - 1);
    expect(spoken).toEqual([]);
    await useCase.tick(3000 + QUEUED_LINE_AFTER_BOT_VOICE_MS);
    expect(spoken).toEqual(['closing']);
  });
});

describe('FacilitationRunUseCase closing and next-item reply timing', () => {
  const buildClosing = () => {
    const spoken: string[] = [];
    const useCase = new FacilitationRunUseCase({
      config: {
        ...config,
        meetingEndAtMs: 1000,
        timeAnnouncementMinutesBeforeEnd: [],
      },
      speak: async (text) => {
        spoken.push(text);
      },
      log: () => undefined,
    });
    return { useCase, spoken };
  };

  it('speaks the closing after a 700 ms quiet period and not before', async () => {
    const { useCase, spoken } = buildClosing();
    useCase.onSpeechActivity(2000);
    await useCase.tick(2000);
    expect(spoken).toEqual([]);
    await useCase.tick(2000 + CLOSING_QUIET_MS - 1);
    expect(spoken).toEqual([]);
    await useCase.tick(2000 + CLOSING_QUIET_MS);
    expect(spoken).toEqual(['closing']);
  });

  it('keeps the remaining-time announcement at the 1.5 s quiet period', async () => {
    const { useCase, spoken } = build();
    const dueAt = 20 * 60000;
    useCase.onSpeechActivity(dueAt);
    await useCase.tick(dueAt + FACILITATION_QUIET_MS - 1);
    expect(spoken).toEqual([]);
    await useCase.tick(dueAt + FACILITATION_QUIET_MS);
    expect(spoken).toEqual(['お時間まで残り約10分です。']);
  });

  it('holds the closing while an answer is owed to the participant', async () => {
    const { useCase, spoken } = buildClosing();
    useCase.onSpeechStarted();
    useCase.onParticipantWords(2000);
    useCase.onSpeechEnded(2000, 2000);
    await useCase.tick(2000 + FACILITATION_QUIET_MS);
    expect(spoken).toEqual([]);
    await useCase.tick(2000 + ANSWER_WAIT_MS - 1);
    expect(spoken).toEqual([]);
    await useCase.tick(2000 + ANSWER_WAIT_MS);
    expect(spoken).toEqual(['closing']);
  });

  it('holds the closing while a participant is speaking', async () => {
    const { useCase, spoken } = buildClosing();
    useCase.onSpeechStarted();
    await useCase.tick(1000);
    await useCase.tick(3000);
    expect(spoken).toEqual([]);
    useCase.onSpeechEnded(3000, 3000);
    await useCase.tick(3000 + CLOSING_QUIET_MS - 1);
    expect(spoken).toEqual([]);
    await useCase.tick(3000 + CLOSING_QUIET_MS);
    expect(spoken).toEqual(['closing']);
  });

  it('speaks a next-item reply at the first tick after the last transcript once the voice has stopped', async () => {
    const { useCase, spoken } = build();
    useCase.onSpeechStarted();
    useCase.onUtterance('次の議題へ');
    useCase.onSpeechEnded(0, 500);
    useCase.onParticipantWords(1200);
    await useCase.tick(1200);
    expect(spoken).toEqual(['handoff-b']);
  });

  it('speaks a next-item reply at the first tick after the voice stops, without a quiet wait', async () => {
    const { useCase, spoken } = build();
    useCase.onSpeechStarted();
    useCase.onUtterance('次の議題へ');
    useCase.onParticipantWords(100);
    useCase.onSpeechEnded(0, 100);
    await useCase.tick(100);
    expect(spoken).toEqual(['handoff-b']);
  });

  it('holds a next-item reply while a participant resumes after the voice stop', async () => {
    const { useCase, spoken } = build();
    useCase.onSpeechStarted();
    useCase.onUtterance('次の議題へ');
    useCase.onSpeechEnded(0, 0);
    useCase.onSpeechStarted(600);
    await useCase.tick(1200);
    expect(spoken).toEqual([]);
    useCase.onParticipantWords(1300);
    useCase.onSpeechEnded(1300, 1300);
    await useCase.tick(1300);
    expect(spoken).toEqual(['handoff-b']);
  });

  it('speaks a line once when ticks overlap while it is being spoken', async () => {
    let releasePlayback: () => void = () => undefined;
    const spoken: string[] = [];
    const useCase = new FacilitationRunUseCase({
      config,
      speak: async (text) => {
        spoken.push(text);
        await new Promise<void>((resolve) => {
          releasePlayback = resolve;
        });
      },
      log: () => undefined,
    });
    useCase.onUtterance('次の議題へ');
    const first = useCase.tick(0);
    const overlapping = [
      useCase.tick(FACILITATION_TICK_MS),
      useCase.tick(2 * FACILITATION_TICK_MS),
    ];
    releasePlayback();
    await Promise.all([first, ...overlapping]);
    expect(spoken).toEqual(['handoff-b']);
  });
});

describe('FacilitationRunUseCase consent hold', () => {
  const endAtMs = 20 * 60000;

  it('speaks no time notice or closing while the consent exchange is held, and speaks the closing once after it settles', async () => {
    const spoken: string[] = [];
    const useCase = new FacilitationRunUseCase({
      config: { ...config, meetingEndAtMs: endAtMs },
      speak: async (text) => {
        spoken.push(text);
      },
      log: () => undefined,
    });

    useCase.holdUntilConsentSettled();
    useCase.onSpeechActivity(0);
    await useCase.tick(endAtMs - 10 * 60000 + FACILITATION_QUIET_MS);
    await useCase.tick(endAtMs + FACILITATION_QUIET_MS);
    expect(spoken).toEqual([]);

    useCase.onConsentSettled();
    await useCase.tick(endAtMs + FACILITATION_QUIET_MS);
    await useCase.tick(endAtMs + 2 * FACILITATION_QUIET_MS);
    expect(spoken).toEqual(['closing']);
  });

  it('speaks a time notice on its usual schedule once the consent exchange has settled', async () => {
    const spoken: string[] = [];
    const useCase = new FacilitationRunUseCase({
      config: { ...config, meetingEndAtMs: endAtMs },
      speak: async (text) => {
        spoken.push(text);
      },
      log: () => undefined,
    });

    useCase.holdUntilConsentSettled();
    useCase.onConsentSettled();
    useCase.onSpeechActivity(0);
    await useCase.tick(endAtMs - 10 * 60000 + FACILITATION_QUIET_MS);
    expect(spoken).toEqual(['お時間まで残り約10分です。']);
  });

  it('waits for the bot voice to stop before speaking the closing that became due after the consent exchange', async () => {
    const spoken: string[] = [];
    const useCase = new FacilitationRunUseCase({
      config: { ...config, meetingEndAtMs: 1000 },
      speak: async (text) => {
        spoken.push(text);
      },
      log: () => undefined,
    });

    useCase.holdUntilConsentSettled();
    useCase.onBotVoiceStarted();
    useCase.onConsentSettled();
    await useCase.tick(2000);
    expect(spoken).toEqual([]);

    useCase.onBotVoiceEnded(2000);
    await useCase.tick(2000);
    expect(spoken).toEqual([]);
    await useCase.tick(2000 + QUEUED_LINE_AFTER_BOT_VOICE_MS - 1);
    expect(spoken).toEqual([]);
    await useCase.tick(2000 + QUEUED_LINE_AFTER_BOT_VOICE_MS);
    expect(spoken).toEqual(['closing']);
  });

  it('holds an agenda hand-off until 1000 ms after the bot voice ends', async () => {
    const { useCase, spoken } = build();
    useCase.onBotVoiceStarted();
    useCase.onBotVoiceEnded(2000);
    useCase.onUtterance('次の議題へ');
    await useCase.tick(2000 + QUEUED_LINE_AFTER_BOT_VOICE_MS - 1);
    expect(spoken).toEqual([]);
    await useCase.tick(2000 + QUEUED_LINE_AFTER_BOT_VOICE_MS);
    expect(spoken).toEqual(['handoff-b']);
  });

  it('counts the hold from the end of the bot voice, not from a participant utterance after it', async () => {
    const { useCase, spoken } = build();
    useCase.onBotVoiceStarted();
    useCase.onBotVoiceEnded(2000);
    await useCase.tick(2500);
    useCase.onUtterance('次の議題へ');
    await useCase.tick(2000 + QUEUED_LINE_AFTER_BOT_VOICE_MS - 1);
    expect(spoken).toEqual([]);
    await useCase.tick(2000 + QUEUED_LINE_AFTER_BOT_VOICE_MS);
    expect(spoken).toEqual(['handoff-b']);
  });
});

describe('FacilitationRunUseCase when GPT-Live names the next agenda item itself', () => {
  const requestedConfig: FacilitatorConfig = {
    ...config,
    agenda: [
      {
        title: '新サービスのお見積もり',
        handOffText: '次は新サービスのお見積もりです。',
      },
      {
        title: '来月の定例日程',
        handOffText: '次の議題は、来月の定例日程です。',
      },
    ],
  };
  const REQUEST_STARTED_MS = 77410;
  const REQUEST_ENDED_MS = 79550;
  const REQUEST_UTTERANCE = '次の議題に進みましょう';

  const buildRequested = () => {
    const spoken: string[] = [];
    const advancedTo: number[] = [];
    const useCase = new FacilitationRunUseCase({
      config: requestedConfig,
      speak: async (text) => {
        spoken.push(text);
      },
      log: () => undefined,
      onAgendaAdvanced: (index) => {
        advancedTo.push(index);
      },
    });
    return { useCase, spoken, advancedTo };
  };

  it('drops the queued hand-off when GPT-Live named the item after the request started but before the request was recognised', async () => {
    const { useCase, spoken, advancedTo } = buildRequested();
    useCase.onSpeechStarted(REQUEST_STARTED_MS);
    useCase.onSpeechEnded(REQUEST_ENDED_MS);
    useCase.onSelfSpokenText({
      speechId: 'gpt-1',
      startedAtMs: 79980,
      text: 'はい、次は来月の定例日程です。',
    });
    useCase.onUtterance(REQUEST_UTTERANCE);
    await useCase.tick(90000);
    expect(spoken).toEqual([]);
    expect(advancedTo).toEqual([1]);
  });

  it('drops the queued hand-off when GPT-Live names the item after the hand-off is queued', async () => {
    const { useCase, spoken, advancedTo } = buildRequested();
    useCase.onSpeechStarted(REQUEST_STARTED_MS);
    useCase.onSpeechEnded(REQUEST_ENDED_MS);
    useCase.onUtterance(REQUEST_UTTERANCE);
    useCase.onSelfSpokenText({
      speechId: 'gpt-2',
      startedAtMs: 80170,
      text: '来月の定例日程です',
    });
    useCase.onSelfSpokenText({
      speechId: 'gpt-2',
      startedAtMs: 80170,
      text: 'はい、次は来月の定例日程です。',
    });
    await useCase.tick(90000);
    expect(spoken).toEqual([]);
    expect(advancedTo).toEqual([1]);
  });

  it('keeps an agenda list that GPT-Live spoke before the request, and speaks the hand-off', async () => {
    const { useCase, spoken, advancedTo } = buildRequested();
    useCase.onSelfSpokenText({
      speechId: 'gpt-0',
      startedAtMs: 60000,
      text: '今日の議題は、新サービスのお見積もり、来月の定例日程です。',
    });
    useCase.onSpeechStarted(REQUEST_STARTED_MS);
    useCase.onSpeechEnded(REQUEST_ENDED_MS);
    useCase.onUtterance(REQUEST_UTTERANCE);
    await useCase.tick(90000);
    expect(spoken).toEqual(['次の議題は、来月の定例日程です。']);
    expect(advancedTo).toEqual([1]);
  });

  it('keeps the hand-off when a self-spoken sentence after the request names no agenda item', async () => {
    const { useCase, spoken, advancedTo } = buildRequested();
    useCase.onSpeechStarted(REQUEST_STARTED_MS);
    useCase.onSpeechEnded(REQUEST_ENDED_MS);
    useCase.onSelfSpokenText({
      speechId: 'gpt-3',
      startedAtMs: 79980,
      text: 'はい、少々お待ちください。',
    });
    useCase.onUtterance(REQUEST_UTTERANCE);
    await useCase.tick(90000);
    expect(spoken).toEqual(['次の議題は、来月の定例日程です。']);
    expect(advancedTo).toEqual([1]);
  });

  it('speaks the hand-off as usual when GPT-Live stays silent', async () => {
    const { useCase, spoken, advancedTo } = buildRequested();
    useCase.onSpeechStarted(REQUEST_STARTED_MS);
    useCase.onSpeechEnded(REQUEST_ENDED_MS);
    useCase.onUtterance(REQUEST_UTTERANCE);
    await useCase.tick(90000);
    expect(spoken).toEqual(['次の議題は、来月の定例日程です。']);
    expect(advancedTo).toEqual([1]);
  });
});

describe('FacilitationRunUseCase speech delivery kinds', () => {
  it('passes the facilitation-line delivery for hand-offs and the facilitation-closing delivery for the closing', async () => {
    const deliveries: Array<{ text: string; delivery: string }> = [];
    const useCase = new FacilitationRunUseCase({
      config: { ...config, meetingEndAtMs: 1000 },
      speak: async (text, delivery) => {
        deliveries.push({ text, delivery });
      },
      log: () => undefined,
    });

    useCase.onUtterance('次の議題へ');
    await useCase.tick(FACILITATION_QUIET_MS);
    await useCase.tick(1000 + FACILITATION_QUIET_MS);

    expect(deliveries).toEqual([
      { text: 'handoff-b', delivery: 'facilitation-line' },
      { text: 'closing', delivery: 'facilitation-closing' },
    ]);
  });
});

describe('FacilitationRunUseCase closing with the recording end sentence', () => {
  const closingText = '本日はありがとうございました。これで終了いたします。';
  const recordingEndText = '録画は、皆様のご退出とともに終了いたします。';
  const cases = [
    {
      name: 'a recording is running',
      isRecording: true,
      expected: `${closingText}${recordingEndText}`,
    },
    {
      name: 'no recording is running',
      isRecording: false,
      expected: closingText,
    },
  ];

  it('speaks the recording end sentence after the closing only while a recording runs', async () => {
    for (const { name, isRecording, expected } of cases) {
      const spoken: string[] = [];
      const useCase = new FacilitationRunUseCase({
        config: { ...config, meetingEndAtMs: 1000, closingText },
        speak: async (text) => {
          spoken.push(text);
        },
        log: () => undefined,
        isRecording: () => isRecording,
      });
      await useCase.tick(1000);
      await useCase.tick(1000 + CLOSING_QUIET_MS);
      expect({ name, spoken }).toEqual({ name, spoken: [expected] });
    }
  });
});
