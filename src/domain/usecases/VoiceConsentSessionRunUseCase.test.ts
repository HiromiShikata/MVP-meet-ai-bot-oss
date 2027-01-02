import { FacilitatorConfig } from '../entities/FacilitatorConfig';
import { VoiceSpeech } from '../entities/VoiceSpeech';
import {
  VoiceAssistantSessionRepository,
  VoiceConsentReplyEvent,
  VoiceSpeechDelivery,
  VoiceUtterance,
} from './adapter-interfaces/VoiceAssistantSessionRepository';
import { VoiceConsentRecordRepository } from './adapter-interfaces/VoiceConsentRecordRepository';
import {
  RECORDING_CONSENT_QUESTION,
  TRANSCRIPTION_CONSENT_QUESTION,
  VoiceConsentSessionRunUseCase,
  isStopRecordingRequest,
} from './VoiceConsentSessionRunUseCase';
import { CLOSING_RECORDING_END_TEXT } from './FacilitationRunUseCase';

class FakeSession implements VoiceAssistantSessionRepository {
  opened: { instructions: string }[] = [];
  spoken: string[] = [];
  replies: (VoiceConsentReplyEvent | null)[] = [
    { reply: 'ok', utterance: 'はい', atMs: 1200 },
  ];
  closeCount = 0;
  exclusiveEvents: string[] = [];
  billed = 0;
  listener: ((event: VoiceUtterance) => void) | null = null;
  speechListener: ((speech: VoiceSpeech) => void) | null = null;
  speechActivityListener: (() => void) | null = null;
  onSpeak: ((text: string) => void) | null = null;
  emptyReplyCount = 0;
  startReAsk = (): void => undefined;
  participantSpokeSinceReAskStarted = (): boolean => false;
  listenForUtterances = (handler: (event: VoiceUtterance) => void): void => {
    this.listener = handler;
  };
  listenForSpeechActivity = (handler: () => void): void => {
    this.speechActivityListener = handler;
  };
  listenForSpeech = (handler: (speech: VoiceSpeech) => void): void => {
    this.speechListener = handler;
  };
  open = async (input: { instructions: string }): Promise<void> => {
    this.opened.push(input);
  };
  yieldingSpoken: string[] = [];
  speak = async (
    text: string,
    delivery?: VoiceSpeechDelivery,
  ): Promise<void> => {
    if (delivery === 'unless-participant-answers')
      this.yieldingSpoken.push(text);
    this.onSpeak?.(text);
    this.spoken.push(text);
  };
  waitForConsentReply = async (): Promise<VoiceConsentReplyEvent | null> => {
    const reply = this.replies.shift() ?? null;
    if (reply === null && ++this.emptyReplyCount > 1000)
      throw new Error('waited for a consent reply that never comes');
    return reply;
  };
  billedSeconds = (): number => this.billed;
  closed = false;
  isClosed = (): boolean => this.closed;
  close = async (): Promise<void> => {
    this.closeCount += 1;
    this.closed = true;
  };
  beginExclusiveSpeech = (): void => {
    this.exclusiveEvents.push('begin');
  };
  endExclusiveSpeech = (): void => {
    this.exclusiveEvents.push('end');
  };
  appendInstructions = (): void => undefined;
}

type CaptionFixture = { speaker: string | null; text: string };

const inertCostWatchSleep = async (milliseconds: number): Promise<void> => {
  void milliseconds;
};

type ParticipantDirectoryFake = {
  listOtherParticipantNames: () => Promise<string[]>;
  listActiveSpeakerNames: () => Promise<string[]>;
};

const run = (
  session: FakeSession,
  records: unknown[] = [],
  overrides: Partial<{
    now: () => number;
    sleep: (ms: number) => Promise<void>;
    isStopped: () => boolean;
    costLimitUsd: number;
    onStopRequested: () => void;
    onCostLimitReached: () => void | Promise<void>;
    facilitator: FacilitatorConfig | null;
    captions: CaptionFixture[];
    log: (message: string) => void;
    recorder: {
      prepare?: () => Promise<void>;
      start: () => Promise<void>;
      recordingOriginAtMs?: () => number | null;
    };
    conversationRecorder: {
      noteCaption: (line: unknown) => void;
      noteSpeech: (speech: unknown) => void;
      noteRecordingStarted: (atMs: number) => void;
      clearCaption?: () => Promise<void>;
      grantConsent: () => Promise<void>;
      discard: () => Promise<void>;
      flush: () => Promise<void>;
    };
    participantDirectory: ParticipantDirectoryFake | null;
    recordAppend: (record: unknown) => Promise<void>;
  }> = {},
) => {
  let fakeNowMs = 1000;
  let sleepCallCount = 0;
  const useCase = new VoiceConsentSessionRunUseCase({
    session,
    consentRecordRepository: {
      append: async (record) => {
        records.push(record);
        await overrides.recordAppend?.(record);
      },
    } as VoiceConsentRecordRepository,
    costLimitUsd: overrides.costLimitUsd ?? 10,
    now: overrides.now ?? (() => fakeNowMs),
    sleep:
      overrides.sleep ??
      (async (milliseconds) => {
        if (++sleepCallCount > 100)
          throw new Error('default fake clock exceeded 100 sleeps');
        fakeNowMs += milliseconds;
      }),
    isStopped: overrides.isStopped ?? (() => sleepCallCount > 0),
    onStopRequested: overrides.onStopRequested,
    onCostLimitReached: overrides.onCostLimitReached,
    log: overrides.log ?? (() => undefined),
    facilitator: overrides.facilitator ?? {
      ...internalFacilitator,
      greetingText: '',
    },
    recorder: overrides.recorder,
    conversationRecorder: overrides.conversationRecorder,
    participantDirectory: overrides.participantDirectory,
  });
  for (const caption of overrides.captions ?? [
    { speaker: 'Guest Taro', text: 'はい' },
  ]) {
    useCase.noteCaption({ timestamp: 't', ...caption });
  }
  return useCase;
};

const guestAnswerCaption = {
  timestamp: 't',
  speaker: 'Guest Taro',
  text: 'はい',
};

const internalFacilitator: FacilitatorConfig = {
  facilitatorName: 'Facilitator',
  companyName: 'テスト株式会社',
  meetingStartAtMs: 0,
  meetingEndAtMs: 3600000,
  greetingText: 'こんにちは。',
  closingText: 'ありがとうございました。',
  agenda: [],
  timeAnnouncementMinutesBeforeEnd: [10, 5],
  botSpeakerName: 'Facilitator',
  internalSpeakerNames: ['Example Host'],
  externalSpeakerNames: ['Guest Taro'],
};

describe('VoiceConsentSessionRunUseCase', () => {
  it('speaks the transcription question before slow attribution and record writes finish', async () => {
    const releaseSlowWork: { current: (() => void) | null } = { current: null };
    const slowWork = new Promise<void>((resolve) => {
      releaseSlowWork.current = resolve;
    });
    const session = new FakeSession();
    let participantDirectoryCallCount = 0;
    let recordAppendCallCount = 0;
    session.replies = [
      { reply: 'refused', utterance: '録画は結構です', atMs: 1200 },
      { reply: 'ok', utterance: '文字起こしはお願いします', atMs: 1300 },
    ];
    const useCase = run(session, [], {
      captions: [
        { speaker: 'Guest Taro', text: '録画は結構です' },
        { speaker: 'Guest Taro', text: '文字起こしはお願いします' },
      ],
      participantDirectory: {
        listOtherParticipantNames: async () => {
          participantDirectoryCallCount += 1;
          if (participantDirectoryCallCount > 1) await slowWork;
          return ['Guest Taro'];
        },
        listActiveSpeakerNames: async () => [],
      },
      recordAppend: async () => {
        recordAppendCallCount += 1;
        if (recordAppendCallCount > 1) await slowWork;
      },
    });

    const consent = useCase.requestRecordingConsent();
    await new Promise((resolve) => setImmediate(resolve));
    expect(session.spoken).toContain(TRANSCRIPTION_CONSENT_QUESTION);
    const release = releaseSlowWork.current;
    if (release === null) throw new Error('slow work was not pending');
    release();
    await expect(consent).resolves.toBe('transcription-only');
  });

  it('reads participant names while the consent question is being spoken', async () => {
    const session = new FakeSession();
    let participantDirectoryRead = false;
    let directoryWasReadDuringQuestion = false;
    session.onSpeak = (text) => {
      if (text === RECORDING_CONSENT_QUESTION)
        directoryWasReadDuringQuestion = participantDirectoryRead;
    };
    const useCase = run(session, [], {
      participantDirectory: {
        listOtherParticipantNames: async () => {
          participantDirectoryRead = true;
          return ['Guest Taro'];
        },
        listActiveSpeakerNames: async () => [],
      },
    });

    await useCase.requestRecordingConsent();

    expect(directoryWasReadDuringQuestion).toBe(true);
  });

  it('opens, asks in Japanese for recording and transcription consent, and records the granted state', async () => {
    const session = new FakeSession();
    const records: unknown[] = [];
    const useCase = run(session, records);
    await expect(useCase.requestRecordingConsent()).resolves.toBe('granted');
    expect(session.opened[0].instructions).not.toContain('Example Assistant');
    expect(session.spoken[0]).toBe(RECORDING_CONSENT_QUESTION);
    expect(records).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          state: expect.objectContaining({ phase: 'asking' }),
          recordedAtMs: 1000,
        }),
        expect.objectContaining({
          state: expect.objectContaining({ phase: 'granted' }),
          recordedAtMs: 1000,
        }),
      ]),
    );
    expect(session.exclusiveEvents).toEqual(['begin', 'end']);
  });

  it('keeps exclusive speech through the final consent reply', async () => {
    const order: string[] = [];
    const finalReplyControl: { release: (() => void) | null } = {
      release: null,
    };
    const finalReply = new Promise<void>((resolve) => {
      finalReplyControl.release = resolve;
    });
    const session = new FakeSession();
    session.speak = async (text) => {
      order.push(`start:${text}`);
      if (text.includes('ありがとうございます')) {
        await finalReply;
        order.push('finished:final-reply');
      }
      session.spoken.push(text);
    };
    const useCase = run(session);

    const consent = useCase.requestRecordingConsent();
    await new Promise((resolve) => setImmediate(resolve));

    expect(session.exclusiveEvents).toEqual(['begin']);
    expect(order[0]).toBe(`start:${RECORDING_CONSENT_QUESTION}`);
    expect(session.exclusiveEvents).not.toContain('end');

    finalReplyControl.release?.();
    await expect(consent).resolves.toBe('granted');
    expect(order).toContain('finished:final-reply');
    expect(session.exclusiveEvents).toEqual(['begin', 'end']);
  });

  it('re-asks once after an unclear answer and refuses recording after a second unclear answer', async () => {
    const session = new FakeSession();
    session.replies = [
      { reply: 'unclear', utterance: 'ええと', atMs: 1000 },
      { reply: 'unclear', utterance: 'わからない', atMs: 2000 },
    ];
    const useCase = run(session);
    await expect(useCase.requestRecordingConsent()).resolves.toBe(
      'not-granted',
    );
    expect(session.spoken).toEqual([
      RECORDING_CONSENT_QUESTION,
      'すみません、もう一度お伺いしてもよろしいでしょうか？',
      RECORDING_CONSENT_QUESTION,
    ]);
    expect(session.closeCount).toBe(1);
    expect(session.exclusiveEvents).toEqual(['begin', 'end']);
  });

  it.each([
    {
      name: 'both refused',
      replies: [
        {
          reply: 'refused' as const,
          utterance: '録画も文字起こしも結構です',
          atMs: 1000,
        },
      ],
      expected: 'not-granted' as const,
    },
    {
      name: 'recording refused only',
      replies: [
        { reply: 'refused' as const, utterance: '録画は結構です', atMs: 1000 },
        {
          reply: 'ok' as const,
          utterance: '文字起こしはお願いします',
          atMs: 1100,
        },
      ],
      expected: 'transcription-only' as const,
    },
  ])(
    'ends exclusive speech for every consent outcome: $name',
    async ({ replies, expected }) => {
      const session = new FakeSession();
      session.replies = replies;
      const useCase = run(session, [], {
        captions: replies.map((reply) => ({
          speaker: 'Guest Taro',
          text: reply.utterance,
        })),
        sleep: inertCostWatchSleep,
        isStopped: () => false,
      });

      await expect(useCase.requestRecordingConsent()).resolves.toBe(expected);
      expect(session.exclusiveEvents).toEqual(['begin', 'end']);
    },
  );

  it('does not open when the cost limit already requires closing and closes idempotently', async () => {
    const session = new FakeSession();
    session.billed = 120;
    const useCase = run(session, [], { costLimitUsd: 0.1 });
    await expect(useCase.requestRecordingConsent()).resolves.toBe(
      'not-granted',
    );
    await useCase.close();
    expect(session.opened).toEqual([]);
    expect(session.closeCount).toBe(1);
  });

  it('closes without recording when stopped while waiting for consent', async () => {
    const session = new FakeSession();
    const useCase = run(session, [], { isStopped: () => true });
    await expect(useCase.requestRecordingConsent()).resolves.toBe(
      'not-granted',
    );
    expect(session.closeCount).toBe(1);
  });
});

describe('VoiceConsentSessionRunUseCase two-question consent', () => {
  it('classifies the complete utterance rather than the adapter reply label', async () => {
    const session = new FakeSession();
    session.replies = [
      {
        reply: 'ok',
        utterance: 'いいえ、録画も文字起こしも結構です',
        atMs: 1100,
      },
      { reply: 'ok', utterance: 'いいえ', atMs: 1200 },
    ];
    const useCase = run(session, [], {
      captions: [
        { speaker: 'Guest Taro', text: 'いいえ、録画も文字起こしも結構です' },
        { speaker: 'Guest Taro', text: 'いいえ' },
      ],
    });

    await expect(useCase.requestRecordingConsent()).resolves.toBe(
      'not-granted',
    );
    expect(session.spoken).toEqual([
      RECORDING_CONSENT_QUESTION,
      '承知いたしました。録画も文字起こしもいたしません。それでは失礼いたします。',
    ]);
  });

  it.each([
    { utterance: '録画は大丈夫です。文字起こしはいりません' },
    { utterance: 'はい、録画はOKですが文字起こしはだめです' },
  ])(
    'starts no recording and grants no transcription when recording is accepted but transcription is refused: $utterance',
    async ({ utterance }) => {
      const session = new FakeSession();
      const recorder = { start: jest.fn(async () => undefined) };
      const conversationRecorder = {
        noteCaption: () => undefined,
        noteSpeech: () => undefined,
        noteRecordingStarted: () => undefined,
        grantConsent: jest.fn(async () => undefined),
        discard: async () => undefined,
        flush: async () => undefined,
      };
      session.replies = [{ reply: 'ok', utterance, atMs: 1100 }];
      const useCase = run(session, [], {
        recorder,
        conversationRecorder,
        captions: [{ speaker: 'Guest Taro', text: utterance }],
      });

      await expect(useCase.requestRecordingConsent()).resolves.toBe(
        'not-granted',
      );
      expect(recorder.start).not.toHaveBeenCalled();
      expect(conversationRecorder.grantConsent).not.toHaveBeenCalled();
      expect(session.spoken).toEqual([
        RECORDING_CONSENT_QUESTION,
        '承知いたしました。録画も文字起こしもいたしません。それでは失礼いたします。',
      ]);
    },
  );

  it('starts no recording when the answer names only recording and never confirms transcription', async () => {
    const session = new FakeSession();
    const recorder = { start: jest.fn(async () => undefined) };
    const conversationRecorder = {
      noteCaption: () => undefined,
      noteSpeech: () => undefined,
      noteRecordingStarted: () => undefined,
      grantConsent: jest.fn(async () => undefined),
      discard: async () => undefined,
      flush: async () => undefined,
    };
    session.replies = [
      { reply: 'ok', utterance: '録画は大丈夫です', atMs: 1100 },
      { reply: 'refused', utterance: 'いいえ', atMs: 1200 },
      { reply: 'refused', utterance: 'いいえ', atMs: 1300 },
    ];
    const useCase = run(session, [], {
      recorder,
      conversationRecorder,
      captions: [{ speaker: 'Guest Taro', text: '録画は大丈夫です' }],
    });

    await expect(useCase.requestRecordingConsent()).resolves.toBe(
      'not-granted',
    );
    expect(recorder.start).not.toHaveBeenCalled();
    expect(conversationRecorder.grantConsent).not.toHaveBeenCalled();
  });

  it.each([
    { utterance: '録画してください' },
    { utterance: '録画OKです' },
    { utterance: '録画しても大丈夫です' },
  ])(
    'asks the transcription question once after a recording-only approval and starts both on an ok: $utterance',
    async ({ utterance }) => {
      const session = new FakeSession();
      const recorder = { start: jest.fn(async () => undefined) };
      const conversationRecorder = {
        noteCaption: () => undefined,
        noteSpeech: () => undefined,
        noteRecordingStarted: () => undefined,
        grantConsent: jest.fn(async () => undefined),
        discard: async () => undefined,
        flush: async () => undefined,
      };
      session.replies = [
        { reply: 'ok', utterance, atMs: 1100 },
        { reply: 'ok', utterance: 'はい', atMs: 1200 },
      ];
      const useCase = run(session, [], {
        recorder,
        conversationRecorder,
        captions: [
          { speaker: 'Guest Taro', text: utterance },
          { speaker: 'Guest Taro', text: 'はい' },
        ],
      });

      await expect(useCase.requestRecordingConsent()).resolves.toBe('granted');
      expect(session.spoken).toEqual([
        RECORDING_CONSENT_QUESTION,
        TRANSCRIPTION_CONSENT_QUESTION,
        'ありがとうございます。では開始させていただきます。',
      ]);
      expect(recorder.start).toHaveBeenCalledTimes(1);
      expect(conversationRecorder.grantConsent).toHaveBeenCalledTimes(1);
    },
  );

  it('starts no recording and ends not granted when the recording-only approval is followed by a refusal of transcription', async () => {
    const session = new FakeSession();
    const recorder = { start: jest.fn(async () => undefined) };
    const conversationRecorder = {
      noteCaption: () => undefined,
      noteSpeech: () => undefined,
      noteRecordingStarted: () => undefined,
      grantConsent: jest.fn(async () => undefined),
      discard: async () => undefined,
      flush: async () => undefined,
    };
    session.replies = [
      { reply: 'ok', utterance: '録画してください', atMs: 1100 },
      { reply: 'refused', utterance: 'いいえ', atMs: 1200 },
    ];
    const useCase = run(session, [], {
      recorder,
      conversationRecorder,
      captions: [{ speaker: 'Guest Taro', text: '録画してください' }],
    });

    await expect(useCase.requestRecordingConsent()).resolves.toBe(
      'not-granted',
    );
    expect(recorder.start).not.toHaveBeenCalled();
    expect(conversationRecorder.grantConsent).not.toHaveBeenCalled();
    expect(session.spoken).toEqual([
      RECORDING_CONSENT_QUESTION,
      TRANSCRIPTION_CONSENT_QUESTION,
      '承知いたしました。録画も文字起こしもいたしません。それでは失礼いたします。',
    ]);
  });

  it('records nothing and does not start when the transcription question after a recording-only approval gets no clear answer', async () => {
    const session = new FakeSession();
    const recorder = { start: jest.fn(async () => undefined) };
    const conversationRecorder = {
      noteCaption: () => undefined,
      noteSpeech: () => undefined,
      noteRecordingStarted: () => undefined,
      grantConsent: jest.fn(async () => undefined),
      discard: async () => undefined,
      flush: async () => undefined,
    };
    session.replies = [
      { reply: 'ok', utterance: '録画してください', atMs: 1100 },
      { reply: 'unclear', utterance: 'うーん', atMs: 1200 },
      { reply: 'unclear', utterance: 'うーん', atMs: 1300 },
    ];
    const useCase = run(session, [], {
      recorder,
      conversationRecorder,
      captions: [{ speaker: 'Guest Taro', text: '録画してください' }],
    });

    await expect(useCase.requestRecordingConsent()).resolves.not.toBe(
      'granted',
    );
    expect(recorder.start).not.toHaveBeenCalled();
    expect(conversationRecorder.grantConsent).not.toHaveBeenCalled();
    expect(session.spoken).not.toContain(
      'ありがとうございます。では開始させていただきます。',
    );
    expect(
      session.spoken.filter((text) => text === RECORDING_CONSENT_QUESTION),
    ).toHaveLength(1);
  });

  it('does not close the meeting until the refusal farewell has finished speaking', async () => {
    const order: string[] = [];
    const session = new FakeSession();
    session.replies = [
      {
        reply: 'refused',
        utterance: 'いいえ、録画も文字起こしも結構です',
        atMs: 1100,
      },
      { reply: 'refused', utterance: 'いいえ', atMs: 1200 },
    ];
    session.speak = async (text) => {
      order.push(`start:${text}`);
      if (text.includes('承知いたしました')) order.push('finished');
    };
    session.close = async () => {
      order.push('close');
    };
    const useCase = run(session, [], {
      captions: [
        { speaker: 'Guest Taro', text: 'いいえ、録画も文字起こしも結構です' },
      ],
    });

    await useCase.requestRecordingConsent();
    expect(order.indexOf('finished')).toBeLessThan(order.indexOf('close'));
  });

  it('prepares recording before asking for consent and starts capture only after consent', async () => {
    const order: string[] = [];
    const session = new FakeSession();
    const useCase = run(session, [], {
      recorder: {
        prepare: async () => {
          order.push('prepare');
        },
        start: async () => {
          order.push('start');
        },
      },
    });
    session.speak = async (text) => {
      order.push(`speak:${text}`);
    };

    await useCase.requestRecordingConsent();
    expect(order.indexOf('prepare')).toBeLessThan(
      order.indexOf(`speak:${RECORDING_CONSENT_QUESTION}`),
    );
    expect(order.indexOf('start')).toBeLessThan(
      order.indexOf('speak:ありがとうございます。では開始させていただきます。'),
    );
  });

  it('does not claim to record when recorder.start fails', async () => {
    const session = new FakeSession();
    const log: string[] = [];
    const useCase = run(session, [], {
      recorder: {
        start: async () => {
          throw new Error('recorder unavailable');
        },
      },
      captions: [{ speaker: 'Guest Taro', text: 'はい' }],
      log: (message) => log.push(message),
    });

    await expect(useCase.requestRecordingConsent()).resolves.toBe(
      'transcription-only',
    );
    expect(session.spoken).not.toContain(
      'ありがとうございます。では開始させていただきます。',
    );
    expect(session.spoken).toContain(
      'ありがとうございます。では文字起こしだけ開始させていただきます。',
    );
    expect(log.join('\n')).not.toContain('録画を開始しました');
  });

  it('starts recording before speaking the granted recording reply', async () => {
    const order: string[] = [];
    const session = new FakeSession();
    session.speak = async (text) => {
      order.push(`speak:${text}`);
    };
    const useCase = run(session, [], {
      recorder: {
        start: async () => {
          order.push('recorder-start');
        },
      },
    });
    await expect(useCase.requestRecordingConsent()).resolves.toBe('granted');
    expect(order.indexOf('recorder-start')).toBeLessThan(
      order.indexOf('speak:ありがとうございます。では開始させていただきます。'),
    );
  });

  it('speaks the first recording sentence within one second of capture start', async () => {
    let nowMs = 1000;
    let recordingStartedAtMs = -1;
    let firstVoiceAtMs = -1;
    const session = new FakeSession();
    session.speak = async (text) => {
      session.spoken.push(text);
      if (text === 'ありがとうございます。では開始させていただきます。')
        firstVoiceAtMs = nowMs;
    };
    const useCase = run(session, [], {
      now: () => nowMs,
      recorder: {
        start: async () => {
          recordingStartedAtMs = nowMs;
          nowMs += 900;
        },
      },
    });

    await useCase.requestRecordingConsent();
    expect(firstVoiceAtMs - recordingStartedAtMs).toBeLessThanOrEqual(1000);
  });

  it('keeps the first recording voice within one second even when starting capture takes time', async () => {
    let nowMs = 1000;
    let recordingStartedAtMs = -1;
    let firstVoiceAtMs = -1;
    const session = new FakeSession();
    session.speak = async (text) => {
      session.spoken.push(text);
      if (text === 'ありがとうございます。では開始させていただきます。')
        firstVoiceAtMs = nowMs;
    };
    const useCase = run(session, [], {
      now: () => nowMs,
      recorder: {
        start: async () => {
          nowMs += 2001;
          recordingStartedAtMs = nowMs;
        },
      },
    });

    await useCase.requestRecordingConsent();

    expect(firstVoiceAtMs - recordingStartedAtMs).toBeLessThanOrEqual(1000);
  });

  it('asks the transcription question after a refusal and returns transcription-only on an ok', async () => {
    const session = new FakeSession();
    session.replies = [
      { reply: 'refused', utterance: '録画は嫌です', atMs: 1100 },
      { reply: 'ok', utterance: '文字起こしはお願いします', atMs: 1200 },
    ];
    const records: { question: string; state: { phase: string } }[] = [];
    const useCase = run(session, records as unknown[], {
      sleep: () => new Promise<void>(() => undefined),
      isStopped: () => false,
      captions: [{ speaker: 'Guest Taro', text: '文字起こしはお願いします' }],
    });
    await expect(useCase.requestRecordingConsent()).resolves.toBe(
      'transcription-only',
    );
    expect(session.spoken).toEqual([
      RECORDING_CONSENT_QUESTION,
      TRANSCRIPTION_CONSENT_QUESTION,
      'ありがとうございます。では文字起こしだけ開始させていただきます。',
    ]);
    expect(records).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          question: 'recording-and-transcription',
          state: expect.objectContaining({ phase: 'refused' }),
        }),
        expect.objectContaining({
          question: 'transcription',
          state: expect.objectContaining({ phase: 'granted' }),
        }),
      ]),
    );
    expect(session.closeCount).toBe(0);
  });

  it.each([
    'いいえ、録画も文字起こしも結構です。',
    '録画も文字起こしも結構です',
  ])(
    'does not ask the transcription question when both consents are refused at once: %s',
    async (utterance) => {
      const session = new FakeSession();
      const records: unknown[] = [];
      session.replies = [{ reply: 'refused', utterance, atMs: 1100 }];
      const useCase = run(session, records, {
        sleep: inertCostWatchSleep,
        isStopped: () => false,
      });

      await expect(useCase.requestRecordingConsent()).resolves.toBe(
        'not-granted',
      );
      expect(session.spoken).toEqual([
        RECORDING_CONSENT_QUESTION,
        '承知いたしました。録画も文字起こしもいたしません。それでは失礼いたします。',
      ]);
      expect(records).not.toContainEqual(
        expect.objectContaining({ question: 'transcription' }),
      );
    },
  );

  it('returns not-granted when both recording and transcription are refused', async () => {
    const session = new FakeSession();
    const recorder = { start: jest.fn(async () => undefined) };
    session.replies = [
      { reply: 'refused', utterance: 'いいえ', atMs: 1100 },
      { reply: 'refused', utterance: 'いいえ', atMs: 1200 },
    ];
    const useCase = run(session, [], { recorder });
    await expect(useCase.requestRecordingConsent()).resolves.toBe(
      'not-granted',
    );
    expect(session.spoken).toEqual([
      RECORDING_CONSENT_QUESTION,
      TRANSCRIPTION_CONSENT_QUESTION,
      '承知いたしました。録画も文字起こしもいたしません。それでは失礼いたします。',
    ]);
    expect(recorder.start).not.toHaveBeenCalled();
  });

  it('speaks the retry apology and asks the same question again after an unclear answer', async () => {
    const session = new FakeSession();
    session.replies = [
      { reply: 'unclear', utterance: 'ええと', atMs: 1100 },
      { reply: 'ok', utterance: 'はい', atMs: 1200 },
    ];
    let nowMs = 1000;
    const useCase = run(session, [], {
      now: () => nowMs,
      captions: [],
      participantDirectory: {
        listOtherParticipantNames: async () => ['Guest Taro'],
        listActiveSpeakerNames: async () => [],
      },
    });
    const nextReply = session.waitForConsentReply;
    session.waitForConsentReply = async () => {
      const reply = await nextReply();
      if (reply !== null) {
        nowMs = reply.atMs;
        useCase.noteCaption({
          timestamp: 't',
          speaker: 'Guest Taro',
          text: reply.utterance,
        });
      }
      return reply;
    };
    await useCase.requestRecordingConsent();
    expect(session.spoken).toEqual([
      RECORDING_CONSENT_QUESTION,
      'すみません、もう一度お伺いしてもよろしいでしょうか？',
      RECORDING_CONSENT_QUESTION,
      'ありがとうございます。では開始させていただきます。',
    ]);
  });

  it('lets only the repeat apology and question yield to a participant who is answering', async () => {
    const session = new FakeSession();
    session.replies = [
      { reply: 'unclear', utterance: 'ええと', atMs: 1100 },
      { reply: 'ok', utterance: 'はい', atMs: 1200 },
    ];

    await run(session, [], {
      participantDirectory: {
        listOtherParticipantNames: async () => ['Guest Taro'],
        listActiveSpeakerNames: async () => [],
      },
    }).requestRecordingConsent();

    expect(session.yieldingSpoken).toEqual([
      'すみません、もう一度お伺いしてもよろしいでしょうか？',
      RECORDING_CONSENT_QUESTION,
    ]);
  });

  it('gives the facilitator name and robot identity from the configuration', async () => {
    const session = new FakeSession();
    const useCase = new VoiceConsentSessionRunUseCase({
      session,
      consentRecordRepository: { append: async () => undefined },
      costLimitUsd: 10,
      now: () => 1000,
      sleep: inertCostWatchSleep,
      isStopped: () => false,
      log: () => undefined,
      facilitator: {
        facilitatorName: 'Facilitator',
        companyName: 'テスト株式会社',
        meetingStartAtMs: 0,
        meetingEndAtMs: 3600000,
        greetingText: '',
        closingText: '',
        agenda: [],
        timeAnnouncementMinutesBeforeEnd: [10, 5],
        botSpeakerName: 'Facilitator',
        internalSpeakerNames: [],
        externalSpeakerNames: ['Guest Taro'],
      },
    });
    useCase.noteCaption(guestAnswerCaption);
    await useCase.requestRecordingConsent();
    expect(session.opened[0].instructions).toEqual(
      expect.stringContaining('テスト株式会社'),
    );
    expect(session.opened[0].instructions).toEqual(
      expect.stringContaining('ロボット'),
    );
    expect(session.opened[0].instructions).not.toContain('Example Assistant');
  });
});

describe('VoiceConsentSessionRunUseCase answer attribution', () => {
  const questionsSpoken = (session: FakeSession) =>
    session.spoken.filter(
      (text) =>
        text === RECORDING_CONSENT_QUESTION ||
        text === TRANSCRIPTION_CONSENT_QUESTION,
    );
  const grantedPhases = (records: unknown[]) =>
    records.filter(
      (record) =>
        (record as { state: { phase: string } }).state.phase === 'granted',
    );

  it('grants on an ok from an external caption speaker and records who answered', async () => {
    const session = new FakeSession();
    const records: unknown[] = [];
    const useCase = run(session, records, {
      facilitator: internalFacilitator,
    });
    await expect(useCase.requestRecordingConsent()).resolves.toBe('granted');
    expect(records).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          state: expect.objectContaining({ phase: 'granted' }),
          participant: 'external',
          speakerName: 'Guest Taro',
        }),
      ]),
    );
  });

  it('does not grant on an ok from a tenant user, and asks once more', async () => {
    const session = new FakeSession();
    session.replies = [
      { reply: 'ok', utterance: 'はい', atMs: 1200 },
      { reply: 'ok', utterance: 'はい', atMs: 1300 },
    ];
    const records: unknown[] = [];
    const useCase = run(session, records, {
      facilitator: internalFacilitator,
      captions: [{ speaker: 'Example Host', text: 'はい' }],
    });
    await expect(useCase.requestRecordingConsent()).resolves.toBe(
      'not-granted',
    );
    expect(questionsSpoken(session)).toEqual([
      RECORDING_CONSENT_QUESTION,
      RECORDING_CONSENT_QUESTION,
    ]);
    expect(grantedPhases(records)).toEqual([]);
  });

  it('does not grant on the bot own voice echoing an ok', async () => {
    const session = new FakeSession();
    session.replies = [
      { reply: 'ok', utterance: 'はい', atMs: 1200 },
      { reply: 'ok', utterance: 'はい', atMs: 1300 },
    ];
    const records: unknown[] = [];
    const useCase = run(session, records, {
      facilitator: internalFacilitator,
      captions: [{ speaker: 'Facilitator', text: 'はい' }],
    });
    await expect(useCase.requestRecordingConsent()).resolves.toBe(
      'not-granted',
    );
    expect(grantedPhases(records)).toEqual([]);
  });

  it('does not grant on an ok that has no caption', async () => {
    const session = new FakeSession();
    session.replies = [
      { reply: 'ok', utterance: 'はい', atMs: 1200 },
      { reply: 'ok', utterance: 'はい', atMs: 1300 },
    ];
    const records: unknown[] = [];
    const useCase = run(session, records, {
      facilitator: internalFacilitator,
      captions: [],
    });
    await expect(useCase.requestRecordingConsent()).resolves.toBe(
      'not-granted',
    );
    expect(grantedPhases(records)).toEqual([]);
  });

  it('does not grant on an ok whose caption has no speaker', async () => {
    const session = new FakeSession();
    session.replies = [
      { reply: 'ok', utterance: 'はい', atMs: 1200 },
      { reply: 'ok', utterance: 'はい', atMs: 1300 },
    ];
    const records: unknown[] = [];
    const useCase = run(session, records, {
      facilitator: internalFacilitator,
      captions: [{ speaker: null, text: 'はい' }],
    });
    await expect(useCase.requestRecordingConsent()).resolves.toBe(
      'not-granted',
    );
    expect(grantedPhases(records)).toEqual([]);
  });

  it('does not grant on an ok from a speaker named in neither list', async () => {
    const session = new FakeSession();
    session.replies = [
      { reply: 'ok', utterance: 'はい', atMs: 1200 },
      { reply: 'ok', utterance: 'はい', atMs: 1300 },
    ];
    const records: unknown[] = [];
    const useCase = run(session, records, {
      facilitator: internalFacilitator,
      captions: [{ speaker: '社内 太郎', text: 'はい' }],
    });
    await expect(useCase.requestRecordingConsent()).resolves.toBe(
      'not-granted',
    );
    expect(grantedPhases(records)).toEqual([]);
  });

  it('never grants when the external speaker list is empty', async () => {
    const session = new FakeSession();
    session.replies = [
      { reply: 'ok', utterance: 'はい', atMs: 1200 },
      { reply: 'ok', utterance: 'はい', atMs: 1300 },
    ];
    const records: unknown[] = [];
    const useCase = run(session, records, {
      facilitator: { ...internalFacilitator, externalSpeakerNames: [] },
      captions: [guestAnswerCaption],
    });
    await expect(useCase.requestRecordingConsent()).resolves.toBe(
      'not-granted',
    );
    expect(grantedPhases(records)).toEqual([]);
  });

  it('still refuses recording when a tenant user refuses', async () => {
    const session = new FakeSession();
    session.replies = [
      { reply: 'refused', utterance: 'だめ', atMs: 1100 },
      { reply: 'ok', utterance: 'はい', atMs: 1200 },
    ];
    const useCase = run(session, [], {
      facilitator: internalFacilitator,
      captions: [
        { speaker: 'Example Host', text: 'だめ' },
        { speaker: 'Guest Taro', text: 'はい' },
      ],
    });
    await expect(useCase.requestRecordingConsent()).resolves.toBe(
      'transcription-only',
    );
    expect(questionsSpoken(session)).toEqual([
      RECORDING_CONSENT_QUESTION,
      TRANSCRIPTION_CONSENT_QUESTION,
    ]);
  });

  it('still refuses recording when a refusal has no caption', async () => {
    const session = new FakeSession();
    session.replies = [
      { reply: 'refused', utterance: 'だめ', atMs: 1100 },
      { reply: 'refused', utterance: 'だめ', atMs: 1200 },
    ];
    const useCase = run(session, [], { captions: [] });
    await expect(useCase.requestRecordingConsent()).resolves.toBe(
      'not-granted',
    );
  });

  it('does not treat an answer as external only because no other participant is on the internal list', async () => {
    const session = new FakeSession();
    session.replies = [
      { reply: 'ok', utterance: 'はい', atMs: 1200 },
      { reply: 'ok', utterance: 'はい', atMs: 1300 },
    ];
    const records: unknown[] = [];
    const useCase = run(session, records, {
      facilitator: { ...internalFacilitator, externalSpeakerNames: [] },
      captions: [],
      participantDirectory: {
        listOtherParticipantNames: async () => ['Guest Taro'],
        listActiveSpeakerNames: async () => [],
      },
    });

    await expect(useCase.requestRecordingConsent()).resolves.toBe(
      'not-granted',
    );
    expect(grantedPhases(records)).toEqual([]);
    expect(records).not.toContainEqual(
      expect.objectContaining({ participant: 'external' }),
    );
  });

  it('does not judge the only other participant external when the answer has no caption', async () => {
    const session = new FakeSession();
    session.replies = [
      { reply: 'ok', utterance: 'はい', atMs: 1200 },
      { reply: 'ok', utterance: 'はい', atMs: 1300 },
    ];
    const records: unknown[] = [];
    const useCase = run(session, records, {
      facilitator: internalFacilitator,
      captions: [],
      participantDirectory: {
        listOtherParticipantNames: async () => ['Guest Taro'],
        listActiveSpeakerNames: async () => [],
      },
    });

    await expect(useCase.requestRecordingConsent()).resolves.toBe(
      'not-granted',
    );
    expect(records).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ participant: 'external' }),
      ]),
    );
  });

  it('does not judge the active speaker external when no caption carries the answer', async () => {
    const session = new FakeSession();
    session.replies = [
      { reply: 'ok', utterance: 'はい', atMs: 1200 },
      { reply: 'ok', utterance: 'はい', atMs: 1300 },
    ];
    const records: unknown[] = [];
    const useCase = run(session, records, {
      facilitator: internalFacilitator,
      captions: [{ speaker: null, text: '別の表現' }],
      participantDirectory: {
        listOtherParticipantNames: async () => ['Example Host', 'Guest Taro'],
        listActiveSpeakerNames: async () => ['Guest Taro'],
      },
    });

    await expect(useCase.requestRecordingConsent()).resolves.toBe(
      'not-granted',
    );
    expect(records).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ participant: 'external' }),
      ]),
    );
  });

  it('asks again only when internal and external participants are both present and neither source decides', async () => {
    const session = new FakeSession();
    session.replies = [
      { reply: 'ok', utterance: 'はい', atMs: 1200 },
      { reply: 'ok', utterance: 'はい', atMs: 1300 },
    ];
    const useCase = run(session, [], {
      facilitator: internalFacilitator,
      captions: [],
      participantDirectory: {
        listOtherParticipantNames: async () => ['Example Host', 'Guest Taro'],
        listActiveSpeakerNames: async () => [],
      },
    });

    await expect(useCase.requestRecordingConsent()).resolves.toBe(
      'not-granted',
    );
    expect(questionsSpoken(session)).toEqual([
      RECORDING_CONSENT_QUESTION,
      RECORDING_CONSENT_QUESTION,
    ]);
  });
});

describe('VoiceConsentSessionRunUseCase next-item reply timing', () => {
  const nextItemFacilitator: FacilitatorConfig = {
    ...internalFacilitator,
    greetingText: '',
    closingText: 'Closing',
    meetingStartAtMs: 0,
    meetingEndAtMs: 30 * 60000,
    timeAnnouncementMinutesBeforeEnd: [],
    agenda: [
      { title: 'First item', handOffText: 'First hand-off' },
      { title: 'Second item', handOffText: 'Second hand-off' },
    ],
  };

  const startConsentWithListeners = async (nowMs: { value: number }) => {
    const session = new FakeSession();
    session.waitForConsentReply = () => new Promise(() => undefined);
    const useCase = run(session, [], {
      now: () => nowMs.value,
      sleep: async () => undefined,
      captions: [],
      facilitator: nextItemFacilitator,
    });
    void useCase.requestRecordingConsent();
    for (let i = 0; i < 50 && session.speechListener === null; i++)
      await new Promise<void>((resolve) => setImmediate(resolve));
    if (session.speechListener === null || session.listener === null)
      throw new Error('speech listeners were not registered');
    return { session, useCase };
  };

  const tickRange = async (
    useCase: VoiceConsentSessionRunUseCase,
    nowMs: { value: number },
    fromMs: number,
    toMs: number,
  ): Promise<void> => {
    for (let t = fromMs; t <= toMs; t += 50) {
      nowMs.value = t;
      await useCase.tickFacilitation();
    }
  };

  it('sends the next-item reply 0.2 s after the last transcript, with the voice stop taken only from the stop event', async () => {
    const nowMs = { value: 22900 };
    const { session, useCase } = await startConsentWithListeners(nowMs);
    const spokenAt: number[] = [];
    session.onSpeak = (text) => {
      if (text === 'Second hand-off') spokenAt.push(nowMs.value);
    };

    nowMs.value = 22900;
    session.speechListener?.({
      speechId: 'turn-1',
      speakerRole: 'participant',
      text: '',
      startedAtMs: 22900,
      completed: false,
    });
    nowMs.value = 23000;
    session.speechListener?.({
      speechId: 'turn-1',
      speakerRole: 'participant',
      text: '次の',
      startedAtMs: 22900,
      completed: false,
    });
    nowMs.value = 23362;
    session.speechListener?.({
      speechId: 'turn-1',
      speakerRole: 'participant',
      text: '',
      startedAtMs: 23362,
      completed: true,
    });
    nowMs.value = 23929;
    session.speechListener?.({
      speechId: 'turn-1',
      speakerRole: 'participant',
      text: '次の議題に進みましょう',
      startedAtMs: 22900,
      completed: false,
    });
    nowMs.value = 24230;
    session.listener?.({
      utterance: '次の議題に進みましょう',
    } as VoiceUtterance);
    session.speechListener?.({
      speechId: 'turn-1',
      speakerRole: 'participant',
      text: '次の議題に進みましょう',
      startedAtMs: 22900,
      completed: true,
    });
    await tickRange(useCase, nowMs, 24230, 24400);

    expect(spokenAt).toEqual([24230]);
  });

  it('holds the next-item reply while the participant resumes, and sends it at the first tick after the new voice stop', async () => {
    const nowMs = { value: 22900 };
    const { session, useCase } = await startConsentWithListeners(nowMs);
    const spokenAt: number[] = [];
    session.onSpeak = (text) => {
      if (text === 'Second hand-off') spokenAt.push(nowMs.value);
    };

    nowMs.value = 22900;
    session.speechListener?.({
      speechId: 'turn-1',
      speakerRole: 'participant',
      text: '',
      startedAtMs: 22900,
      completed: false,
    });
    nowMs.value = 23362;
    session.speechListener?.({
      speechId: 'turn-1',
      speakerRole: 'participant',
      text: '',
      startedAtMs: 23362,
      completed: true,
    });
    nowMs.value = 23929;
    session.speechListener?.({
      speechId: 'turn-1',
      speakerRole: 'participant',
      text: '次の議題に進みましょう',
      startedAtMs: 22900,
      completed: false,
    });
    nowMs.value = 23950;
    session.speechListener?.({
      speechId: 'turn-2',
      speakerRole: 'participant',
      text: '',
      startedAtMs: 23950,
      completed: false,
    });
    await tickRange(useCase, nowMs, 23950, 24130);
    expect(spokenAt).toEqual([]);

    nowMs.value = 24200;
    session.listener?.({
      utterance: '次の議題に進みましょう',
    } as VoiceUtterance);
    session.speechListener?.({
      speechId: 'turn-2',
      speakerRole: 'participant',
      text: '',
      startedAtMs: 24200,
      completed: true,
    });
    await tickRange(useCase, nowMs, 24200, 25000);

    expect(spokenAt).toEqual([24200]);
  });
});

describe('VoiceConsentSessionRunUseCase timing and conversation log', () => {
  it('speaks the stop-recording acknowledgement exactly once', async () => {
    const session = new FakeSession();
    const useCase = run(session, []);
    await useCase.requestRecordingConsent();

    session.listener?.({ utterance: '録画を止めてください', reply: 'unclear' });
    session.listener?.({ utterance: '録画を止めてください', reply: 'unclear' });

    expect(
      session.spoken.filter(
        (text) =>
          text ===
          '承知いたしました。録画と文字起こしを止めて、これまでの記録も削除いたします。',
      ),
    ).toHaveLength(1);
  });

  it('does not log the utterance text when a participant requests stopping', async () => {
    const logs: string[] = [];
    const session = new FakeSession();
    const useCase = run(session, [], {
      log: (message) => logs.push(message),
    });
    await useCase.requestRecordingConsent();

    session.listener?.({
      utterance: '録画を止めてください。秘密の発言です',
      reply: 'unclear',
    });

    expect(logs.join('\n')).not.toContain('秘密の発言です');
  });

  it('decides within the attribution deadline without a fixed wait when the reply caption is present', async () => {
    let nowMs = 1000;
    const sleepCalls: number[] = [];
    let sleepCallCount = 0;
    const session = new FakeSession();
    session.waitForConsentReply = async () => {
      nowMs = 1200;
      return { reply: 'ok', utterance: 'はい', atMs: nowMs };
    };
    const records: { recordedAtMs: number; state: { phase: string } }[] = [];
    const useCase = run(session, records as unknown[], {
      now: () => nowMs,
      sleep: async (milliseconds) => {
        if (++sleepCallCount > 1000)
          throw new Error('timing test exceeded 1000 fake sleep calls');
        sleepCalls.push(milliseconds);
      },
      captions: [{ speaker: 'Guest Taro', text: 'はい' }],
      costLimitUsd: 0.1,
    });
    session.speak = async (text) => {
      session.spoken.push(text);
      if (text === 'ありがとうございます。では開始させていただきます。')
        session.billed = 120;
    };

    await expect(useCase.requestRecordingConsent()).resolves.toBe('granted');

    const decision = records.find((record) => record.state.phase === 'granted');
    expect(decision).toBeDefined();
    if (decision === undefined)
      throw new Error('granted decision was not recorded');
    expect(decision.recordedAtMs - 1200).toBeLessThanOrEqual(1500);
    expect(sleepCalls).not.toContain(3000);
    expect(session.closeCount).toBe(1);
  });

  it('decides within the attribution deadline when the reply caption arrives while waiting', async () => {
    let nowMs = 1000;
    const sleepCalls: number[] = [];
    let sleepCallCount = 0;
    const session = new FakeSession();
    session.waitForConsentReply = async () => {
      nowMs = 1200;
      useCase.noteCaption({
        timestamp: 't',
        speaker: 'Guest Taro',
        text: 'はい',
      });
      return { reply: 'ok', utterance: 'はい', atMs: nowMs };
    };
    const records: { recordedAtMs: number; state: { phase: string } }[] = [];
    const useCase: VoiceConsentSessionRunUseCase = run(
      session,
      records as unknown[],
      {
        now: () => nowMs,
        captions: [],
        participantDirectory: {
          listOtherParticipantNames: async () => ['Guest Taro'],
          listActiveSpeakerNames: async () => [],
        },
        costLimitUsd: 0.1,
        sleep: async (milliseconds) => {
          if (++sleepCallCount > 1000)
            throw new Error('timing test exceeded 1000 fake sleep calls');
          sleepCalls.push(milliseconds);
          nowMs += milliseconds;
        },
      },
    );
    session.speak = async (text) => {
      session.spoken.push(text);
      if (text === 'ありがとうございます。では開始させていただきます。')
        session.billed = 120;
    };

    await expect(useCase.requestRecordingConsent()).resolves.toBe('granted');

    const decision = records.find((record) => record.state.phase === 'granted');
    expect(decision).toBeDefined();
    if (decision === undefined)
      throw new Error('granted decision was not recorded');
    expect(decision.recordedAtMs - 1200).toBeLessThanOrEqual(1500);
    expect(sleepCalls).not.toContain(3000);
    expect(session.closeCount).toBe(1);
  });
});

describe('VoiceConsentSessionRunUseCase after consent', () => {
  it.each([
    {
      name: 'recording consent',
      replies: [{ reply: 'ok' as const, utterance: 'はい', atMs: 1200 }],
      captions: [{ speaker: 'Guest Taro', text: 'はい' }],
      expected: 'granted' as const,
    },
    {
      name: 'transcription-only consent',
      replies: [
        { reply: 'refused' as const, utterance: '録画は嫌です', atMs: 1100 },
        {
          reply: 'ok' as const,
          utterance: '文字起こしはお願いします',
          atMs: 1200,
        },
      ],
      captions: [
        { speaker: 'Guest Taro', text: '録画は嫌です' },
        { speaker: 'Guest Taro', text: '文字起こしはお願いします' },
      ],
      expected: 'transcription-only' as const,
    },
  ])(
    'starts the cost watch after $name and closes when its limit is reached',
    async ({ replies, captions, expected }) => {
      const session = new FakeSession();
      session.replies = replies;
      const sleepCalls: number[] = [];
      const useCase = run(session, [], {
        costLimitUsd: 0.1,
        captions,
        sleep: async (milliseconds) => {
          sleepCalls.push(milliseconds);
          session.billed = 120;
        },
      });
      const watchCost = jest
        .spyOn(
          useCase as unknown as { watchCost: () => Promise<void> },
          'watchCost',
        )
        .mockResolvedValue(undefined);

      await expect(useCase.requestRecordingConsent()).resolves.toBe(expected);
      expect(watchCost).toHaveBeenCalledTimes(1);
      watchCost.mockRestore();
      await (
        useCase as unknown as { watchCost: () => Promise<void> }
      ).watchCost();

      expect(sleepCalls).toContain(1000);
      expect(session.closeCount).toBe(1);
    },
  );

  it('stops the recording only on the stop command, never on a refusal word in ordinary speech', async () => {
    const cases: {
      utterance: string;
      reply: 'refused' | 'unclear';
      stops: number;
    }[] = [
      { utterance: 'それはできません', reply: 'refused', stops: 0 },
      { utterance: 'いいえ、録画は嫌です', reply: 'refused', stops: 0 },
      { utterance: '録画を止めないでください', reply: 'refused', stops: 0 },
      { utterance: '録画を止めてください', reply: 'unclear', stops: 1 },
    ];
    for (const testCase of cases) {
      const session = new FakeSession();
      const stops: number[] = [];
      const useCase = run(session, [], {
        onStopRequested: () => stops.push(1),
        participantDirectory: {
          listOtherParticipantNames: async () => ['Guest Taro'],
          listActiveSpeakerNames: async () => [],
        },
      });
      await expect(useCase.requestRecordingConsent()).resolves.toBe('granted');
      session.listener?.({
        utterance: testCase.utterance,
        reply: testCase.reply,
      });
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect({ utterance: testCase.utterance, stops: stops.length }).toEqual({
        utterance: testCase.utterance,
        stops: testCase.stops,
      });
    }
  });
});

describe('VoiceConsentSessionRunUseCase facilitation', () => {
  const facilitator = {
    facilitatorName: 'Facilitator',
    companyName: 'テスト株式会社',
    meetingStartAtMs: 0,
    meetingEndAtMs: 20 * 60000,
    greetingText: 'こんにちは、テスト株式会社の Facilitator です。',
    closingText: 'そろそろまとめに入ります。',
    agenda: [{ title: '一つ目', handOffText: '次は二つ目の議題です。' }],
    timeAnnouncementMinutesBeforeEnd: [10, 5],
    botSpeakerName: 'Facilitator',
    internalSpeakerNames: ['Example Host'],
    externalSpeakerNames: ['Guest Taro'],
  };

  it('speaks the greeting before the consent question', async () => {
    const session = new FakeSession();
    const useCase = new VoiceConsentSessionRunUseCase({
      session,
      consentRecordRepository: { append: async () => undefined },
      costLimitUsd: 10,
      now: () => 1000,
      sleep: inertCostWatchSleep,
      isStopped: () => false,
      log: () => undefined,
      facilitator,
    });
    useCase.noteCaption(guestAnswerCaption);
    await useCase.requestRecordingConsent();
    expect(session.spoken[0]).toBe(facilitator.greetingText);
    expect(session.spoken[1]).toBe(RECORDING_CONSENT_QUESTION);
  });

  it('does not start the closing while a customer utterance is incomplete', async () => {
    const session = new FakeSession();
    let nowMs = 0;
    const useCase = new VoiceConsentSessionRunUseCase({
      session,
      consentRecordRepository: { append: async () => undefined },
      costLimitUsd: 10,
      now: () => nowMs,
      sleep: () => new Promise<void>(() => undefined),
      isStopped: () => false,
      log: () => undefined,
      facilitator: { ...facilitator, meetingEndAtMs: 1000 },
    });
    useCase.noteCaption(guestAnswerCaption);
    await useCase.requestRecordingConsent();
    session.speechListener?.({
      speechId: 'customer-question',
      speakerRole: 'participant',
      text: '質問があります',
      startedAtMs: 0,
      completed: false,
    });
    nowMs = 1000;

    await useCase.tickFacilitation();

    expect(session.spoken).not.toContain(facilitator.closingText);
  });

  const startTimedMeeting = async (
    meetingEndAtMs: number,
    replies?: (VoiceConsentReplyEvent | null)[],
  ) => {
    const session = new FakeSession();
    if (replies !== undefined) session.replies = replies;
    const clock = { nowMs: 0 };
    const spokenAt: { text: string; atMs: number }[] = [];
    const useCase = new VoiceConsentSessionRunUseCase({
      session,
      consentRecordRepository: { append: async () => undefined },
      costLimitUsd: 10,
      now: () => clock.nowMs,
      sleep: () => new Promise<void>(() => undefined),
      isStopped: () => false,
      log: () => undefined,
      facilitator: { ...facilitator, meetingEndAtMs },
    });
    useCase.noteCaption(guestAnswerCaption);
    await useCase.requestRecordingConsent();
    session.onSpeak = (text) => spokenAt.push({ text, atMs: clock.nowMs });
    const emit = (
      speakerRole: VoiceSpeech['speakerRole'],
      text: string,
      completed: boolean,
    ) =>
      session.speechListener?.({
        speechId: speakerRole,
        speakerRole,
        text,
        startedAtMs: clock.nowMs,
        completed,
      });
    const timeline = async (
      untilMs: number,
      events: [number, () => void][] = [],
    ) => {
      while (clock.nowMs < untilMs) {
        clock.nowMs += 100;
        for (const [atMs, event] of events) if (atMs === clock.nowMs) event();
        await useCase.tickFacilitation();
      }
    };
    return {
      spokenAt,
      closings: () =>
        spokenAt.filter(({ text }) => text.startsWith(facilitator.closingText)),
      timeline,
      participantVoiceStarts: () => emit('participant', '', false),
      participantWords: () => emit('participant', '質問です', false),
      participantVoiceEnds: () => emit('participant', '', true),
      botText: () => emit('bot', '答えです', false),
      botVoiceStarts: () => emit('bot', '', false),
      botVoiceEnds: () => emit('bot', '', true),
      stopRecordingByVoice: () =>
        session.listener?.({
          utterance: '録画を止めてください',
          reply: 'unclear',
        } as VoiceUtterance),
    };
  };

  it('speaks the recording end sentence after the closing while the recording runs', async () => {
    const meeting = await startTimedMeeting(11600);

    await meeting.timeline(30000);

    expect(meeting.closings().map(({ text }) => text)).toEqual([
      `${facilitator.closingText}録画は、皆様のご退出とともに終了いたします。`,
    ]);
  });

  it('speaks the closing without the recording end sentence when the recording was refused', async () => {
    const meeting = await startTimedMeeting(11600, [
      { reply: 'refused', utterance: '録画は結構です', atMs: 1200 },
      { reply: 'ok', utterance: 'はい', atMs: 1200 },
    ]);

    await meeting.timeline(30000);

    expect(meeting.closings().map(({ text }) => text)).toEqual([
      facilitator.closingText,
    ]);
  });

  it('speaks the closing without the recording end sentence when the recording is stopped during the meeting', async () => {
    const meeting = await startTimedMeeting(11600);

    await meeting.timeline(30000, [[2000, meeting.stopRecordingByVoice]]);

    expect(meeting.closings().map(({ text }) => text)).toEqual([
      facilitator.closingText,
    ]);
  });

  it('starts the closing only after the voice of the answer to the last utterance has ended', async () => {
    const meeting = await startTimedMeeting(11600);

    await meeting.timeline(30000, [
      [9000, meeting.participantVoiceStarts],
      [10000, meeting.participantWords],
      [13100, meeting.participantVoiceEnds],
      [13300, meeting.botText],
      [16300, meeting.botVoiceStarts],
      [20500, meeting.botVoiceEnds],
    ]);

    expect(meeting.closings()).toEqual([
      {
        text: facilitator.closingText + CLOSING_RECORDING_END_TEXT,
        atMs: 21500,
      },
    ]);
  });

  it('starts the closing six seconds after the participant voice ends when no answer comes', async () => {
    const meeting = await startTimedMeeting(11600);

    await meeting.timeline(30000, [
      [9000, meeting.participantVoiceStarts],
      [10000, meeting.participantWords],
      [13100, meeting.participantVoiceEnds],
    ]);

    expect(meeting.closings()).toEqual([
      {
        text: facilitator.closingText + CLOSING_RECORDING_END_TEXT,
        atMs: 19100,
      },
    ]);
  });

  it('closes after the exchange of a participant who goes on talking past the scheduled end', async () => {
    const meeting = await startTimedMeeting(11600);

    await meeting.timeline(40000, [
      [9000, meeting.participantVoiceStarts],
      [10000, meeting.participantWords],
      [13000, meeting.participantVoiceEnds],
      [15000, meeting.participantVoiceStarts],
      [16000, meeting.participantWords],
      [20000, meeting.participantWords],
      [21000, meeting.participantVoiceEnds],
      [25000, meeting.botVoiceStarts],
      [28000, meeting.botVoiceEnds],
    ]);

    expect(meeting.closings()).toEqual([
      {
        text: facilitator.closingText + CLOSING_RECORDING_END_TEXT,
        atMs: 29000,
      },
    ]);
  });

  it('holds the remaining-time notice until the owed answer has been voiced', async () => {
    const meeting = await startTimedMeeting(11 * 60000);

    await meeting.timeline(70000, [
      [57000, meeting.participantVoiceStarts],
      [58000, meeting.participantWords],
      [59000, meeting.participantVoiceEnds],
      [62000, meeting.botVoiceStarts],
      [66000, meeting.botVoiceEnds],
    ]);

    expect(meeting.spokenAt).toEqual([
      { text: expect.stringContaining('残り約10分'), atMs: 67000 },
    ]);
  });

  it('does not postpone the closing for ever under continuous background noise', async () => {
    const meeting = await startTimedMeeting(11600);

    await meeting.timeline(30000, [[9000, meeting.participantVoiceStarts]]);

    expect(meeting.closings()).toEqual([
      {
        text: facilitator.closingText + CLOSING_RECORDING_END_TEXT,
        atMs: 17600,
      },
    ]);
  });

  it('does not postpone the closing for ever under repeated noise bursts', async () => {
    const meeting = await startTimedMeeting(11600);
    const bursts = Array.from(
      { length: 30 },
      (_, index) => 9000 + index * 1000,
    );

    await meeting.timeline(30000, [
      ...bursts.map((atMs): [number, () => void] => [
        atMs,
        meeting.participantVoiceStarts,
      ]),
      ...bursts.map((atMs): [number, () => void] => [
        atMs + 500,
        meeting.participantVoiceEnds,
      ]),
    ]);

    expect(meeting.closings()).toEqual([
      {
        text: facilitator.closingText + CLOSING_RECORDING_END_TEXT,
        atMs: 17600,
      },
    ]);
  });

  it('announces the remaining time and the closing from the tick, once each, and stops after close', async () => {
    const session = new FakeSession();
    let nowMs = 0;
    const useCase = new VoiceConsentSessionRunUseCase({
      session,
      consentRecordRepository: { append: async () => undefined },
      costLimitUsd: 10,
      now: () => nowMs,
      sleep: () => new Promise<void>(() => undefined),
      isStopped: () => false,
      log: () => undefined,
      facilitator,
    });
    useCase.noteCaption(guestAnswerCaption);
    await useCase.requestRecordingConsent();
    session.speechListener?.({
      speechId: 'participant-speech',
      speakerRole: 'participant',
      text: '発話中',
      startedAtMs: nowMs,
      completed: false,
    });
    nowMs = 10 * 60000 + 1;
    await useCase.tickFacilitation();
    session.speechListener?.({
      speechId: 'participant-speech',
      speakerRole: 'participant',
      text: '発話中',
      startedAtMs: nowMs,
      completed: true,
    });
    nowMs = 15 * 60000 + 1;
    await useCase.tickFacilitation();
    nowMs = 20 * 60000;
    await useCase.tickFacilitation();
    await useCase.tickFacilitation();
    expect(session.spoken.slice(3)).toEqual([
      expect.stringContaining('残り約10分'),
      expect.stringContaining('残り約5分'),
      facilitator.closingText + CLOSING_RECORDING_END_TEXT,
    ]);
    await useCase.close();
    nowMs = 20 * 60000 + 1;
    await useCase.tickFacilitation();
    expect(session.spoken).toHaveLength(6);
  });

  it('hands off the agenda item when a participant asks for the next agenda item', async () => {
    const session = new FakeSession();
    const useCase = new VoiceConsentSessionRunUseCase({
      session,
      consentRecordRepository: { append: async () => undefined },
      costLimitUsd: 10,
      now: () => 0,
      sleep: () => new Promise<void>(() => undefined),
      isStopped: () => false,
      log: () => undefined,
      facilitator: {
        ...facilitator,
        agenda: [
          { title: '一つ目', handOffText: '一つ目の議題です。' },
          { title: '二つ目', handOffText: '次は二つ目の議題です。' },
        ],
      },
    });
    useCase.noteCaption(guestAnswerCaption);
    await useCase.requestRecordingConsent();
    session.listener?.({
      utterance: '次の議題に進みましょう',
      reply: 'unclear',
    });
    expect(session.spoken).toContain('次は二つ目の議題です。');
  });

  it('keeps transcription-only running and stops it when a participant asks to stop transcription', async () => {
    const session = new FakeSession();
    session.replies = [
      { reply: 'refused', utterance: '録画は嫌です', atMs: 1100 },
      { reply: 'ok', utterance: '文字起こしはお願いします', atMs: 1200 },
    ];
    const stops: number[] = [];
    const useCase = run(session, [], {
      onStopRequested: () => stops.push(1),
      sleep: () => new Promise<void>(() => undefined),
      isStopped: () => false,
      captions: [{ speaker: 'Guest Taro', text: '文字起こしはお願いします' }],
    });
    await expect(useCase.requestRecordingConsent()).resolves.toBe(
      'transcription-only',
    );
    expect(session.closeCount).toBe(0);
    session.listener?.({
      utterance: '文字起こしを止めてください',
      reply: 'unclear',
    });
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(stops).toEqual([1]);
  });
});

describe('isStopRecordingRequest', () => {
  it.each([
    ['録画を止めてください', true],
    ['やっぱり録画を止めてください', true],
    ['録画を停止してください', true],
    ['録画をやめて', true],
    ['文字起こしを止めてください', true],
    ['文字起こしをやめて', true],
    ['録画を止めないでください', false],
    ['文字起こしは停止しないでください', false],
    ['録画は途中で止まっていませんか', false],
    ['録画をやめてはいけません', false],
    ['録画を止めてもいいですか', false],
    ['はい、録画してもいいですよ', false],
    ['いいえ、録画は結構です', false],
  ])('classifies %s as %s', (utterance, expected) => {
    expect(isStopRecordingRequest(utterance)).toBe(expected);
  });
});

describe('VoiceConsentSessionRunUseCase recording start screen', () => {
  it('clears the caption before the recording starts', async () => {
    const order: string[] = [];
    const useCase = run(new FakeSession(), [], {
      sleep: inertCostWatchSleep,
      isStopped: () => false,
      recorder: {
        start: async () => {
          order.push('record');
        },
      },
      conversationRecorder: {
        noteCaption: () => undefined,
        noteSpeech: () => undefined,
        noteRecordingStarted: () => undefined,
        clearCaption: async () => {
          order.push('clear');
        },
        grantConsent: async () => undefined,
        discard: async () => undefined,
        flush: async () => undefined,
      },
    });

    await useCase.requestRecordingConsent();

    expect(order).toEqual(['clear', 'record']);
  });

  it('records the first video capture moment after recorder start resolves', async () => {
    let recordingOriginAtMs: number | null = null;
    const recordingStartedAtMs: number[] = [];
    const useCase = run(new FakeSession(), [], {
      sleep: inertCostWatchSleep,
      isStopped: () => false,
      recorder: {
        start: async () => {
          await Promise.resolve();
          recordingOriginAtMs = 4321;
        },
        recordingOriginAtMs: () => recordingOriginAtMs,
      },
      conversationRecorder: {
        noteCaption: () => undefined,
        noteSpeech: () => undefined,
        noteRecordingStarted: (atMs) => recordingStartedAtMs.push(atMs),
        grantConsent: async () => undefined,
        discard: async () => undefined,
        flush: async () => undefined,
      },
    });

    await useCase.requestRecordingConsent();

    expect(recordingStartedAtMs).toEqual([4321]);
  });
});

describe('VoiceConsentSessionRunUseCase departure while waiting for consent', () => {
  const startAtMs = 1000;

  const runInVirtualTime = async (scenario: {
    countAt: (elapsedMs: number) => number | null;
    consentReplyAtMs: number | null;
  }) => {
    let nowMs = startAtMs;
    let finished = false;
    const timers: { atMs: number; fire: () => void }[] = [];
    const delay = (milliseconds: number): Promise<void> =>
      new Promise((resolve) => {
        timers.push({ atMs: nowMs + milliseconds, fire: resolve });
      });
    const session = new FakeSession();
    session.waitForConsentReply = async (
      timeoutMs = 0,
    ): Promise<VoiceConsentReplyEvent | null> => {
      const replyAtMs =
        scenario.consentReplyAtMs === null
          ? null
          : startAtMs + scenario.consentReplyAtMs;
      if (replyAtMs !== null && replyAtMs <= nowMs + timeoutMs) {
        await delay(Math.max(0, replyAtMs - nowMs));
        return { reply: 'ok', utterance: 'はい', atMs: nowMs };
      }
      await delay(timeoutMs);
      return null;
    };
    const participantDirectory = {
      listOtherParticipantNames: async (): Promise<string[]> =>
        scenario.countAt(nowMs - startAtMs) === 0 ? [] : ['Guest Taro'],
      listActiveSpeakerNames: async (): Promise<string[]> => [],
      countOtherParticipants: async (): Promise<number | null> =>
        scenario.countAt(nowMs - startAtMs),
    };
    const useCase = run(session, [], {
      now: () => nowMs,
      sleep: delay,
      isStopped: () => finished,
      participantDirectory,
    });
    let outcome: { scope: string; elapsedMs: number } | null = null;
    void useCase.requestRecordingConsent().then((scope) => {
      outcome = { scope, elapsedMs: nowMs - startAtMs };
    });
    for (let step = 0; step < 2000 && outcome === null; step += 1) {
      await new Promise((resolve) => setImmediate(resolve));
      if (outcome !== null) break;
      timers.sort((left, right) => left.atMs - right.atMs);
      const next = timers.shift();
      if (!next) continue;
      nowMs = Math.max(nowMs, next.atMs);
      next.fire();
    }
    finished = true;
    const settled = outcome as { scope: string; elapsedMs: number } | null;
    if (settled === null) throw new Error('consent request never finished');
    return { ...settled, session };
  };

  it.each([
    { question: 'first', leftAtMs: 5000, questionsAsked: 1 },
    { question: 'second', leftAtMs: 40000, questionsAsked: 2 },
  ])(
    'stops within 3 s when everyone leaves during the $question question',
    async ({ leftAtMs, questionsAsked }) => {
      const result = await runInVirtualTime({
        countAt: (elapsedMs) => (elapsedMs < leftAtMs ? 1 : 0),
        consentReplyAtMs: null,
      });

      expect(result.scope).toBe('not-granted');
      expect(result.elapsedMs).toBeGreaterThanOrEqual(leftAtMs);
      expect(result.elapsedMs).toBeLessThanOrEqual(leftAtMs + 3000);
      expect(result.session.closeCount).toBe(1);
      expect(
        result.session.spoken.filter((text) => text.includes('録画')),
      ).toHaveLength(questionsAsked);
    },
  );

  it.each([
    { situation: 'others remain', countAt: () => 2 },
    { situation: 'every reading fails', countAt: () => null },
    {
      situation: 'one reading fails while others remain',
      countAt: (elapsedMs: number) =>
        elapsedMs >= 5000 && elapsedMs < 5500 ? null : 1,
    },
    {
      situation: 'readings keep failing after others were seen',
      countAt: (elapsedMs: number) => (elapsedMs < 5000 ? 1 : null),
    },
  ])('keeps waiting for consent when $situation', async ({ countAt }) => {
    const result = await runInVirtualTime({
      countAt,
      consentReplyAtMs: 12000,
    });

    expect(result.scope).toBe('granted');
    expect(result.elapsedMs).toBeGreaterThanOrEqual(12000);
  });
});

describe('recording acknowledgement timing contract', () => {
  it('corrects the acknowledgement when recorder.start fails later', async () => {
    const session = new FakeSession();
    const useCase = run(session, [], {
      recorder: {
        start: () =>
          new Promise<void>((_resolve, reject) => {
            setTimeout(() => reject(new Error('start failed')), 20);
          }),
      },
    });
    await useCase.requestRecordingConsent();
    expect(session.spoken).toContain(
      '申し訳ありません。録画は開始できませんでした。文字起こしだけ開始させていただきます。',
    );
  });

  it('speaks the acknowledgement before recorder.start resolves', async () => {
    let releaseStart!: () => void;
    const start = new Promise<void>((resolve) => {
      releaseStart = resolve;
    });
    const session = new FakeSession();
    const useCase = run(session, [], {
      recorder: { start: () => start },
    });
    const consent = useCase.requestRecordingConsent();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(session.spoken).toContain(
      'ありがとうございます。では開始させていただきます。',
    );
    releaseStart();
    await consent;
  });

  it('does not acknowledge when recorder.start rejects immediately', async () => {
    const session = new FakeSession();
    const useCase = run(session, [], {
      recorder: {
        start: async () => Promise.reject(new Error('start failed')),
      },
    });
    await expect(useCase.requestRecordingConsent()).resolves.toBeDefined();
    expect(session.spoken).not.toContain(
      'ありがとうございます。では開始させていただきます。',
    );
  });
});

describe('VoiceConsentSessionRunUseCase closing and time notice during consent', () => {
  const facilitator = {
    facilitatorName: 'Facilitator',
    companyName: 'テスト株式会社',
    meetingStartAtMs: 0,
    meetingEndAtMs: 20 * 60000,
    greetingText: 'こんにちは、テスト株式会社の Facilitator です。',
    closingText: 'そろそろまとめに入ります。',
    agenda: [{ title: '一つ目', handOffText: '次は二つ目の議題です。' }],
    timeAnnouncementMinutesBeforeEnd: [10, 5],
    botSpeakerName: 'Facilitator',
    internalSpeakerNames: ['Example Host'],
    externalSpeakerNames: ['Guest Taro'],
  };

  it('does not speak the closing that became due during the greeting and consent, and speaks it once after the consent exchange', async () => {
    const session = new FakeSession();
    const nowMs = 1000;
    session.replies = [{ reply: 'ok', utterance: 'はい', atMs: nowMs + 200 }];
    const useCase = new VoiceConsentSessionRunUseCase({
      session,
      consentRecordRepository: { append: async () => undefined },
      costLimitUsd: 10,
      now: () => nowMs,
      sleep: () => new Promise<void>(() => undefined),
      isStopped: () => false,
      log: () => undefined,
      facilitator: { ...facilitator, meetingEndAtMs: 1000 },
    });
    session.onSpeak = (text) => {
      if (text === facilitator.greetingText) void useCase.tickFacilitation();
    };
    useCase.noteCaption(guestAnswerCaption);
    await useCase.requestRecordingConsent();
    expect(session.spoken).not.toContain(facilitator.closingText);

    await useCase.tickFacilitation();
    expect(
      session.spoken.filter((text) => text.startsWith(facilitator.closingText)),
    ).toHaveLength(1);
  });

  it('does not speak a time notice that became due during the consent exchange until it has settled', async () => {
    const session = new FakeSession();
    const nowMs = facilitator.meetingEndAtMs - 10 * 60000;
    session.replies = [{ reply: 'ok', utterance: 'はい', atMs: nowMs + 200 }];
    const useCase = new VoiceConsentSessionRunUseCase({
      session,
      consentRecordRepository: { append: async () => undefined },
      costLimitUsd: 10,
      now: () => nowMs,
      sleep: () => new Promise<void>(() => undefined),
      isStopped: () => false,
      log: () => undefined,
      facilitator,
    });
    const tenMinuteNotice = 'お時間まで残り約10分です。';
    session.onSpeak = (text) => {
      if (text === facilitator.greetingText) void useCase.tickFacilitation();
    };
    useCase.noteCaption(guestAnswerCaption);
    await useCase.requestRecordingConsent();
    expect(session.spoken).not.toContain(tenMinuteNotice);

    await useCase.tickFacilitation();
    expect(
      session.spoken.filter((text) => text === tenMinuteNotice),
    ).toHaveLength(1);
  });
});

describe('VoiceConsentSessionRunUseCase external participant judgement', () => {
  type Meeting = {
    internal?: string[];
    external?: string[];
    bot?: string;
    participants?: string[];
    active?: string[];
    caption?: string;
  };

  const answerYes = async (meeting: Meeting) => {
    const session = new FakeSession();
    session.replies = [
      { reply: 'ok', utterance: 'はい', atMs: 1200 },
      { reply: 'ok', utterance: 'はい', atMs: 1300 },
    ];
    const records: {
      state: { phase: string };
      participant: string | null;
    }[] = [];
    const recorder = { start: jest.fn(async () => undefined) };
    const { participants } = meeting;
    const useCase = run(session, records as unknown[], {
      facilitator: {
        ...internalFacilitator,
        greetingText: '',
        botSpeakerName: meeting.bot ?? 'Facilitator',
        internalSpeakerNames: meeting.internal ?? ['Hanako Aoyama'],
        externalSpeakerNames: meeting.external ?? [],
      },
      captions:
        meeting.caption === undefined
          ? []
          : [{ speaker: meeting.caption, text: 'はい' }],
      participantDirectory:
        participants === undefined
          ? null
          : {
              listOtherParticipantNames: async () => participants,
              listActiveSpeakerNames: async () => meeting.active ?? [],
            },
      recorder,
    });
    const scope = await useCase.requestRecordingConsent();
    return {
      scope,
      recordingStarts: recorder.start.mock.calls.length,
      judgements: records
        .map((record) => record.participant)
        .filter((participant) => participant !== null),
    };
  };

  const recordedAsExternal = {
    scope: 'granted',
    recordingStarts: 1,
    judgements: ['external'],
  };

  const expectNoRecording = (result: Awaited<ReturnType<typeof answerYes>>) => {
    expect(result.scope).toBe('not-granted');
    expect(result.recordingStarts).toBe(0);
    expect(result.judgements).not.toContain('external');
  };

  const sameNames: [string, string][] = [
    ['青山 花子', '花子 青山'],
    ['青山 花子', '青山花子'],
    ['青山花子', '花子 青山'],
    ['花子 青山', '青山花子'],
    ['青山 花子', '青山\u3000花子'],
    ['Hanako Aoyama', 'aoyama hanako'],
    ['Hanako Aoyama', 'HANAKO AOYAMA'],
    ['Hanako Aoyama', 'AoyamaHanako'],
    ['Hanako Aoyama', 'Ｈａｎａｋｏ　Ａｏｙａｍａ'],
    ['アオヤマ ハナコ', 'ﾊﾅｺ ｱｵﾔﾏ'],
    ['Aoyama Hanako', 'HanakoAoyama'],
    ['HanakoAoyama', 'Aoyama Hanako'],
    ['Hanako Midori Aoyama', 'AoyamaHanakoMidori'],
  ];

  it.each(sameNames)(
    'records when the answerer %#: configured external %s is shown in the meeting as %s',
    async (configured, shown) => {
      for (const meeting of [
        { caption: shown },
        {
          participants: ['Ichiro Midori', shown],
          active: [shown],
          caption: shown,
        },
      ]) {
        await expect(
          answerYes({
            ...meeting,
            internal: ['Ichiro Midori'],
            external: [configured],
          }),
        ).resolves.toEqual(recordedAsExternal);
      }
    },
  );

  it.each(sameNames)(
    'does not record when the answerer %#: configured internal %s is shown in the meeting as %s',
    async (configured, shown) => {
      for (const meeting of [
        { internal: [configured], caption: shown },
        {
          internal: [configured],
          participants: [shown],
          caption: shown,
        },
        {
          internal: ['Ichiro Midori', configured],
          participants: ['Ichiro Midori', shown],
          active: [shown],
          caption: shown,
        },
      ]) {
        const result = await answerYes(meeting);
        expectNoRecording(result);
        expect(result.judgements).toContain('internal');
      }
    },
  );

  it.each<[string, string, Meeting]>([
    [
      'an uninvited internal person with an unmatched name answers while the guest is absent',
      'Ken (Design)',
      {
        internal: ['Saburo Kaede'],
        external: ['Jiro Sakurai'],
        participants: ['Saburo Kaede', 'Ken (Design)'],
        caption: 'Ken (Design)',
      },
    ],
    [
      'a misspelled internal guest answers',
      'Hanakko Aoyama',
      {
        external: ['Jiro Sakurai'],
        participants: ['Hanakko Aoyama'],
        caption: 'Hanakko Aoyama',
      },
    ],
    [
      'a misspelled external name is shown while every internal person is present',
      'J. Sakurai',
      {
        external: ['Jiro Sakurai'],
        participants: ['Hanako Aoyama', 'J. Sakurai'],
        caption: 'J. Sakurai',
      },
    ],
    [
      'no one in the meeting matches an internal name',
      'Saburo Kaede',
      {
        internal: ['青山 花子'],
        external: ['Jiro Sakurai'],
        participants: ['Hanako Aoyama', 'Saburo Kaede'],
        caption: 'Saburo Kaede',
      },
    ],
    [
      'the internal name is configured in kanji and shown romanized',
      'Hanako Aoyama',
      {
        internal: ['青山 花子'],
        participants: ['Hanako Aoyama'],
        caption: 'Hanako Aoyama',
      },
    ],
    [
      'no external name is configured',
      'Jiro Sakurai',
      {
        participants: ['Hanako Aoyama', 'Jiro Sakurai'],
        caption: 'Jiro Sakurai',
      },
    ],
  ])(
    'records only once the name is listed as external: %s',
    async (_situation, answerer, meeting) => {
      expectNoRecording(await answerYes(meeting));
      await expect(
        answerYes({
          ...meeting,
          external: [...(meeting.external ?? []), answerer],
        }),
      ).resolves.toEqual(recordedAsExternal);
    },
  );

  it.each<[string, Meeting]>([
    [
      'the meeting has only one internal person',
      { participants: ['Hanako Aoyama'], caption: 'Hanako Aoyama' },
    ],
    [
      'the meeting has only internal people',
      {
        internal: ['Hanako Aoyama', 'Ichiro Midori'],
        participants: ['aoyama hanako', 'MIDORI ICHIRO'],
        active: ['aoyama hanako'],
      },
    ],
    [
      'the answerer is unknown',
      {
        external: ['Jiro Sakurai'],
        participants: ['Jiro Sakurai', 'Saburo Kaede'],
      },
    ],
    [
      'the answerer matches both an external and an internal name',
      { external: ['Aoyama Hanako'], caption: 'Hanako Aoyama' },
    ],
    [
      'the answerer matches both an external name and the bot name',
      {
        bot: 'Meeting Helper',
        external: ['Helper Meeting'],
        caption: 'Helper Meeting',
      },
    ],
    [
      'the answerer is the bot under another word order',
      {
        bot: 'Meeting Helper',
        participants: ['Hanako Aoyama', 'helper meeting'],
        active: ['helper meeting'],
      },
    ],
  ])('does not record when %s', async (_situation, meeting) => {
    expectNoRecording(await answerYes(meeting));
  });

  it.each<[string, Meeting]>([
    [
      'an internal person while only the external guest is listed',
      {
        external: ['Jiro Sakurai'],
        participants: ['Jiro Sakurai'],
        caption: 'Hanako Aoyama',
      },
    ],
    [
      'an internal person while the external guest is the only active speaker',
      {
        external: ['Jiro Sakurai'],
        participants: ['Jiro Sakurai', 'Saburo Kaede', 'Ken (Design)'],
        active: ['Jiro Sakurai'],
        caption: 'Hanako Aoyama',
      },
    ],
    [
      'an unknown person while only the external guest is listed',
      {
        external: ['Jiro Sakurai'],
        participants: ['Jiro Sakurai'],
        caption: 'Shiro Tsubaki',
      },
    ],
  ])(
    'does not replace the caption speaker with a guessed name when the caption names %s',
    async (_situation, meeting) => {
      expectNoRecording(await answerYes(meeting));
    },
  );

  it.each<[string, Meeting]>([
    [
      'the participant list holds only the external guest',
      {
        external: ['Jiro Sakurai'],
        participants: ['Jiro Sakurai'],
      },
    ],
    [
      'the external guest is the only active speaker',
      {
        external: ['Jiro Sakurai'],
        participants: ['Hanako Aoyama', 'Jiro Sakurai'],
        active: ['Jiro Sakurai'],
      },
    ],
    [
      'the answerer is absent from the participant list',
      {
        internal: ['Saburo Kaede'],
        external: ['Jiro Sakurai'],
        participants: ['Jiro Sakurai'],
        active: ['Jiro Sakurai'],
      },
    ],
  ])(
    'does not judge an answer external without a caption when %s',
    async (_situation, meeting) => {
      expectNoRecording(await answerYes(meeting));
    },
  );

  it.each<[string, Meeting]>([
    [
      'an invited guest matches one of several external names',
      {
        external: ['櫻井 次郎', 'Jiro Sakurai', 'jiro.sakurai'],
        participants: ['Hanako Aoyama', 'sakurai jiro'],
        caption: 'sakurai jiro',
      },
    ],
    [
      'no internal person is present',
      {
        external: ['Jiro Sakurai'],
        participants: ['Jiro Sakurai'],
        caption: 'Jiro Sakurai',
      },
    ],
    [
      'several unmatched people are present as well',
      {
        external: ['Jiro Sakurai'],
        participants: ['Jiro Sakurai', 'Saburo Kaede', 'Ken (Design)'],
        active: ['Jiro Sakurai'],
        caption: 'Jiro Sakurai',
      },
    ],
    [
      'the caption names the external guest while an internal person is the active speaker',
      {
        external: ['Jiro Sakurai'],
        participants: ['Hanako Aoyama', 'Jiro Sakurai'],
        active: ['Hanako Aoyama'],
        caption: 'Jiro Sakurai',
      },
    ],
    [
      'the caption names the external guest while the listed internal host is the active speaker',
      {
        internal: ['Saburo Kaede'],
        external: ['Jiro Sakurai'],
        participants: ['Saburo Kaede', 'Jiro Sakurai'],
        active: ['Saburo Kaede'],
        caption: 'Jiro Sakurai',
      },
    ],
  ])('records when %s', async (_situation, meeting) => {
    await expect(answerYes(meeting)).resolves.toEqual(recordedAsExternal);
  });

  const longNameWords = Array.from(
    { length: 30 },
    (_, index) => `Word${String(index + 10)}`,
  );
  const longName = longNameWords.join(' ');
  const reorderedLongName = [...longNameWords].reverse().join(' ');

  const sharedShortTokens = Array.from({ length: 27 }, (_, index) =>
    'a'.repeat(6 * ((index % 6) + 1)),
  );
  const markerPositions = Array.from({ length: 6 }, (_, first) =>
    Array.from({ length: 6 - first }, (_, second) =>
      Array.from({ length: 6 - first - second }, (_, third) => [
        first,
        first + second,
        first + second + third,
      ]),
    ).flat(),
  ).flat();
  const lettersSharingNames = markerPositions.map((positions, nameIndex) => {
    const markers = positions.map(
      (position) => `${'a'.repeat(position)}b${'a'.repeat(6 - position)}`,
    );
    const offset = nameIndex % sharedShortTokens.length;
    const tokens = [
      ...sharedShortTokens.slice(offset),
      ...sharedShortTokens.slice(0, offset),
    ];
    return [
      ...tokens.slice(0, 2),
      markers[0],
      ...tokens.slice(2, 3),
      markers[1],
      ...tokens.slice(3, 4),
      markers[2],
      ...tokens.slice(4),
    ].join(' ');
  });

  it('judges a meeting of 30 long names sharing the same letters in the usual time', async () => {
    const present = lettersSharingNames.slice(0, 30);
    const unshownNames = lettersSharingNames.slice(30);
    const outsider = present[29];
    const startedAtMs = performance.now();

    const result = await answerYes({
      internal: unshownNames.slice(0, 20),
      external: [...unshownNames.slice(20), outsider],
      participants: present,
      active: [outsider],
      caption: outsider,
    });

    expect(performance.now() - startedAtMs).toBeLessThan(2000);
    expect(result).toEqual(recordedAsExternal);
  });

  it.each([
    ['in another order', reorderedLongName],
    ['in another order without spaces', reorderedLongName.replaceAll(' ', '')],
    [
      'in another order in full-width capitals',
      reorderedLongName
        .toUpperCase()
        .replace(/[!-~]/g, (character) =>
          String.fromCharCode(character.charCodeAt(0) + 0xfee0),
        ),
    ],
  ])('matches a 30-word display name shown %s', async (_variant, shown) => {
    await expect(
      answerYes({
        external: [longName],
        participants: ['Hanako Aoyama', shown],
        active: [shown],
        caption: shown,
      }),
    ).resolves.toEqual(recordedAsExternal);

    const internal = await answerYes({
      internal: [longName],
      participants: [shown, 'Jiro Sakurai'],
      active: [shown],
      caption: shown,
    });
    expectNoRecording(internal);
    expect(internal.judgements).toContain('internal');
  });

  it('does not match a 30-word display name that differs by one word', async () => {
    const other = [...longNameWords.slice(1), 'Word99'].join(' ');

    expectNoRecording(
      await answerYes({
        external: [longName],
        participants: ['Hanako Aoyama', other],
        active: [other],
        caption: other,
      }),
    );
  });

  it('records an external guest named in the config while a participant has a 30-word display name', async () => {
    await expect(
      answerYes({
        external: ['Jiro Sakurai'],
        participants: ['Hanako Aoyama', longName, 'Jiro Sakurai'],
        active: ['Jiro Sakurai'],
        caption: 'Jiro Sakurai',
      }),
    ).resolves.toEqual(recordedAsExternal);
  });

  it('accepts a refusal and a stop request from a participant with a 30-word display name', async () => {
    const refusal = 'いいえ、録画も文字起こしも結構です';
    const facilitator = {
      ...internalFacilitator,
      greetingText: '',
      internalSpeakerNames: ['Hanako Aoyama'],
      externalSpeakerNames: ['Jiro Sakurai'],
    };
    const participantDirectory = {
      listOtherParticipantNames: async () => ['Jiro Sakurai', longName],
      listActiveSpeakerNames: async () => [],
    };
    const refusing = new FakeSession();
    refusing.replies = [{ reply: 'refused', utterance: refusal, atMs: 1200 }];
    const recorder = { start: jest.fn(async () => undefined) };
    await expect(
      run(refusing, [], {
        facilitator,
        participantDirectory,
        captions: [{ speaker: longName, text: refusal }],
        recorder,
      }).requestRecordingConsent(),
    ).resolves.toBe('not-granted');
    expect(recorder.start).not.toHaveBeenCalled();

    const session = new FakeSession();
    const onStopRequested = jest.fn();
    const useCase = run(session, [], {
      facilitator,
      participantDirectory,
      captions: [{ speaker: 'Jiro Sakurai', text: 'はい' }],
      onStopRequested,
    });
    await expect(useCase.requestRecordingConsent()).resolves.toBe('granted');
    useCase.noteCaption({
      timestamp: 't',
      speaker: longName,
      text: '録画を止めてください',
    });
    session.listener?.({
      utterance: '録画を止めてください',
      reply: 'unclear',
    });
    expect(onStopRequested).toHaveBeenCalledTimes(1);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(onStopRequested).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['an internal person', 'Hanako Aoyama'],
    ['an external guest', 'Jiro Sakurai'],
    ['an unknown person', 'Saburo Kaede'],
  ])(
    'accepts a refusal of recording and transcription from %s',
    async (_who, speaker) => {
      const utterance = 'いいえ、録画も文字起こしも結構です';
      const session = new FakeSession();
      session.replies = [{ reply: 'refused', utterance, atMs: 1200 }];
      const recorder = { start: jest.fn(async () => undefined) };
      const useCase = run(session, [], {
        facilitator: {
          ...internalFacilitator,
          greetingText: '',
          internalSpeakerNames: ['Hanako Aoyama'],
          externalSpeakerNames: ['Jiro Sakurai'],
        },
        captions: [{ speaker, text: utterance }],
        recorder,
      });

      await expect(useCase.requestRecordingConsent()).resolves.toBe(
        'not-granted',
      );
      expect(recorder.start).not.toHaveBeenCalled();
      expect(session.spoken).toEqual([
        RECORDING_CONSENT_QUESTION,
        '承知いたしました。録画も文字起こしもいたしません。それでは失礼いたします。',
      ]);
    },
  );

  it.each([
    ['an internal person', 'Hanako Aoyama'],
    ['an external guest', 'Jiro Sakurai'],
    ['an unknown person', 'Saburo Kaede'],
  ])('accepts a stop request from %s', async (_who, speaker) => {
    const session = new FakeSession();
    const onStopRequested = jest.fn();
    const useCase = run(session, [], {
      facilitator: {
        ...internalFacilitator,
        greetingText: '',
        internalSpeakerNames: ['Hanako Aoyama'],
        externalSpeakerNames: ['Jiro Sakurai'],
      },
      captions: [{ speaker: 'Jiro Sakurai', text: 'はい' }],
      onStopRequested,
    });
    await expect(useCase.requestRecordingConsent()).resolves.toBe('granted');

    useCase.noteCaption({
      timestamp: 't',
      speaker,
      text: '録画を止めてください',
    });
    session.listener?.({
      utterance: '録画を止めてください',
      reply: 'unclear',
    });
    await new Promise<void>((resolve) => setImmediate(resolve));

    expect(onStopRequested).toHaveBeenCalledTimes(1);
  });
});

describe('VoiceConsentSessionRunUseCase stop request after the voice session closed', () => {
  const stopRequest = '録画を止めてください';

  const settle = async (): Promise<void> => {
    await new Promise<void>((resolve) => setImmediate(resolve));
  };

  const consented = async (
    input: {
      session?: FakeSession;
      costLimitUsd?: number;
      sleep?: (milliseconds: number) => Promise<void>;
      expected?: 'granted' | 'transcription-only';
      discard?: () => Promise<void>;
      onStopRequested?: () => void | Promise<void>;
      log?: (message: string) => void;
    } = {},
  ) => {
    const session = input.session ?? new FakeSession();
    const discard = jest.fn(
      input.discard ?? (async (): Promise<void> => undefined),
    );
    const onStopRequested = jest.fn(input.onStopRequested ?? (() => undefined));
    const useCase = run(session, [], {
      costLimitUsd: input.costLimitUsd,
      sleep: input.sleep ?? (() => new Promise<void>(() => undefined)),
      isStopped: () => false,
      onStopRequested,
      log: input.log,
      conversationRecorder: {
        noteCaption: () => undefined,
        noteSpeech: () => undefined,
        noteRecordingStarted: () => undefined,
        grantConsent: async () => undefined,
        discard,
        flush: async () => undefined,
      },
      captions:
        input.expected === 'transcription-only'
          ? [
              { speaker: 'Guest Taro', text: '録画は嫌です' },
              { speaker: 'Guest Taro', text: '文字起こしはお願いします' },
            ]
          : undefined,
    });
    await expect(useCase.requestRecordingConsent()).resolves.toBe(
      input.expected ?? 'granted',
    );
    const caption = async (
      text: string,
      speaker: string | null = 'Guest Taro',
    ): Promise<void> => {
      useCase.noteCaption({ timestamp: 't', speaker, text });
      await settle();
    };
    const utterance = async (text: string): Promise<void> => {
      session.listener?.({ utterance: text, reply: 'unclear' });
      await settle();
    };
    const stops = (): { discards: number; stopRequests: number } => ({
      discards: discard.mock.calls.length,
      stopRequests: onStopRequested.mock.calls.length,
    });
    return { session, useCase, caption, utterance, stops };
  };

  const notStopped = { discards: 0, stopRequests: 0 };
  const stoppedOnce = { discards: 1, stopRequests: 1 };

  it.each(['granted', 'transcription-only'] as const)(
    'stops and deletes the records on a caption after the cost limit closed the session with consent %s',
    async (expected) => {
      const session = new FakeSession();
      if (expected === 'transcription-only')
        session.replies = [
          { reply: 'refused', utterance: '録画は嫌です', atMs: 1100 },
          { reply: 'ok', utterance: '文字起こしはお願いします', atMs: 1200 },
        ];
      const { caption, stops } = await consented({
        session,
        expected,
        costLimitUsd: 0.1,
        sleep: async () => {
          session.billed = 120;
        },
      });
      await settle();
      expect(session.closeCount).toBe(1);
      expect(stops()).toEqual(notStopped);

      await caption(stopRequest);

      expect(stops()).toEqual(stoppedOnce);
    },
  );

  it.each<[string, string | null]>([
    ['an external guest', 'Guest Taro'],
    ['an internal person', 'Example Host'],
    ['an unknown person', 'Saburo Kaede'],
    ['nobody named by the caption', null],
  ])(
    'stops on a caption from %s after the session closed by itself',
    async (_who, speaker) => {
      const { session, caption, stops } = await consented();
      session.closed = true;

      await caption(stopRequest, speaker);

      expect(stops()).toEqual(stoppedOnce);
      expect(session.closeCount).toBe(0);
    },
  );

  it.each<[string, string, string]>([
    ['a negated request', '録画を止めないでください', 'Guest Taro'],
    ['a question', '録画を止めてもいいですか', 'Guest Taro'],
    ['a refusal word in ordinary speech', 'それはできません', 'Guest Taro'],
    ['the caption of the bot', stopRequest, 'Facilitator'],
    ['the caption of the bot in capitals', stopRequest, 'FACILITATOR'],
  ])(
    'does not stop on %s after the session closed',
    async (_situation, text, speaker) => {
      const { session, caption, stops } = await consented();
      session.closed = true;

      await caption(text, speaker);
      expect(stops()).toEqual(notStopped);

      await caption(stopRequest);
      expect(stops()).toEqual(stoppedOnce);
    },
  );

  it('does not stop on a caption alone while the session is open', async () => {
    const { session, caption, stops } = await consented();

    await caption(stopRequest);
    expect(stops()).toEqual(notStopped);

    session.closed = true;
    await caption(stopRequest);
    expect(stops()).toEqual(stoppedOnce);
  });

  it('stops only once for repeated captions of one request', async () => {
    const { session, caption, utterance, stops } = await consented();
    session.closed = true;

    await caption('録画を止めて');
    await caption(stopRequest);
    await caption(stopRequest);
    expect(stops()).toEqual(stoppedOnce);
    await utterance(stopRequest);

    expect(stops()).toEqual(stoppedOnce);
  });

  it('stops only once when a voice request is followed by its caption after the session closed', async () => {
    const { session, caption, utterance, stops } = await consented();

    await caption(stopRequest);
    await utterance(stopRequest);
    session.closed = true;
    await caption(stopRequest);

    expect(stops()).toEqual(stoppedOnce);
  });

  it.each<[string, () => Promise<void>]>([
    ['fails', async () => Promise.reject(new Error('speech failed'))],
    ['never finishes', () => new Promise<void>(() => undefined)],
  ])(
    'stops on a caption after the session closed when the spoken reply %s',
    async (_outcome, reply) => {
      const { session, caption, stops } = await consented();
      session.closed = true;
      session.speak = reply;

      await caption(stopRequest);

      expect(stops()).toEqual(stoppedOnce);
    },
  );

  it('stops on a voice request when the spoken reply fails', async () => {
    const { session, utterance, stops } = await consented();
    session.speak = async () => Promise.reject(new Error('speech failed'));

    await utterance(stopRequest);

    expect(stops()).toEqual(stoppedOnce);
  });

  it('continues stopping when discarding records fails', async () => {
    const logs: string[] = [];
    const onStopRequested = jest.fn();
    const { utterance, stops } = await consented({
      discard: async () => Promise.reject(new Error('discard failed')),
      onStopRequested,
      log: (message) => logs.push(message),
    });

    await utterance(stopRequest);

    expect(stops()).toEqual(stoppedOnce);
    expect(onStopRequested).toHaveBeenCalledTimes(1);
    expect(logs).toContain(
      'Stop recording discard failed: Error: discard failed',
    );
  });

  it('continues stopping and logs when the stop callback fails', async () => {
    const logs: string[] = [];
    const discard = jest.fn(async (): Promise<void> => undefined);
    const { utterance, stops } = await consented({
      discard,
      onStopRequested: async () => Promise.reject(new Error('callback failed')),
      log: (message) => logs.push(message),
    });

    await utterance(stopRequest);

    expect(stops()).toEqual(stoppedOnce);
    expect(discard).toHaveBeenCalledTimes(1);
    expect(logs).toContain(
      'Stop recording callback failed: Error: callback failed',
    );
  });
});

describe('VoiceConsentSessionRunUseCase caption observation and attribution timing', () => {
  const REASK_TEXT = 'すみません、もう一度お伺いしてもよろしいでしょうか？';

  it('asks the recording question only after caption observation starts', async () => {
    const session = new FakeSession();
    session.replies = [
      { reply: 'refused', utterance: 'いいえ', atMs: 1500 },
      { reply: 'refused', utterance: 'いいえ', atMs: 1600 },
    ];
    const clock = { nowMs: 1000 };
    const observation: { resolve: ((outcome: 'observing') => void) | null } = {
      resolve: null,
    };
    const observed = new Promise<'observing'>((resolve) => {
      observation.resolve = resolve;
    });
    const questionSpokenAtMs: number[] = [];
    session.onSpeak = (text) => {
      if (text === RECORDING_CONSENT_QUESTION) {
        questionSpokenAtMs.push(clock.nowMs);
      }
    };
    const useCase = run(session, [], {
      now: () => clock.nowMs,
      sleep: async (milliseconds) => {
        clock.nowMs += milliseconds;
        if (clock.nowMs >= 1300) observation.resolve?.('observing');
      },
      isStopped: () => false,
      captions: [],
    });

    await useCase.requestRecordingConsent({
      observed,
      event: () => undefined,
    });

    expect(questionSpokenAtMs).toHaveLength(1);
    expect(questionSpokenAtMs[0]).toBeGreaterThanOrEqual(1300);
  });

  it('asks the recording question after 15000 ms at the latest and writes its event', async () => {
    const session = new FakeSession();
    session.replies = [
      { reply: 'refused', utterance: 'いいえ', atMs: 1500 },
      { reply: 'refused', utterance: 'いいえ', atMs: 1600 },
    ];
    const clock = { nowMs: 1000 };
    const observed = new Promise<'observing'>(() => undefined);
    const questionSpokenAtMs: number[] = [];
    const captionEvents: string[] = [];
    session.onSpeak = (text) => {
      if (text === RECORDING_CONSENT_QUESTION) {
        questionSpokenAtMs.push(clock.nowMs);
      }
    };
    const useCase = run(session, [], {
      now: () => clock.nowMs,
      sleep: async (milliseconds) => {
        clock.nowMs += milliseconds;
      },
      isStopped: () => false,
      captions: [],
    });

    await useCase.requestRecordingConsent({
      observed,
      event: (message) => {
        captionEvents.push(message);
      },
    });

    expect(questionSpokenAtMs).toEqual([16000]);
    expect(captionEvents).toEqual([
      'Caption observation did not start within 15000 ms; asking the recording question without waiting.',
    ]);
  });

  it('counts an acceptance as external when its caption arrives 1500 ms later', async () => {
    const session = new FakeSession();
    session.replies = [
      { reply: 'ok', utterance: 'はい', atMs: 1000 },
      { reply: 'refused', utterance: 'いいえ', atMs: 1100 },
    ];
    const clock = { nowMs: 1000 };
    const records: unknown[] = [];
    const sink: { useCase: VoiceConsentSessionRunUseCase | null } = {
      useCase: null,
    };
    let captionDelivered = false;
    const useCase = run(session, records, {
      now: () => clock.nowMs,
      sleep: async (milliseconds) => {
        clock.nowMs += milliseconds;
        if (!captionDelivered && clock.nowMs >= 2500) {
          captionDelivered = true;
          sink.useCase?.noteCaption({
            timestamp: 't',
            speaker: 'Guest Taro',
            text: 'はい',
          });
        }
      },
      isStopped: () => clock.nowMs >= 4000,
      captions: [],
    });
    sink.useCase = useCase;

    await useCase.requestRecordingConsent();

    const recorded = records as { participant: string | null }[];
    expect(recorded.map((record) => record.participant)).toContain('external');
  });

  it('leaves an acceptance without a caption unidentified after 2000 ms and records no speaker', async () => {
    const session = new FakeSession();
    session.replies = [
      { reply: 'ok', utterance: 'はい', atMs: 1000 },
      { reply: 'refused', utterance: 'いいえ', atMs: 3100 },
      { reply: 'refused', utterance: 'いいえ', atMs: 3200 },
    ];
    const clock = { nowMs: 1000 };
    const records: unknown[] = [];
    const reAskSpokenAtMs: number[] = [];
    session.onSpeak = (text) => {
      if (text === REASK_TEXT) reAskSpokenAtMs.push(clock.nowMs);
    };
    const useCase = run(session, records, {
      now: () => clock.nowMs,
      sleep: async (milliseconds) => {
        clock.nowMs += milliseconds;
      },
      isStopped: () => false,
      captions: [],
    });

    await useCase.requestRecordingConsent();

    const recorded = records as {
      participant: string | null;
      speakerName: string | null;
    }[];
    expect(reAskSpokenAtMs).toEqual([3000]);
    expect(
      recorded.every(
        (record) =>
          record.participant !== 'external' && record.speakerName === null,
      ),
    ).toBe(true);
  });

  it('handles a refusal without waiting for captions', async () => {
    const session = new FakeSession();
    session.replies = [
      { reply: 'refused', utterance: 'いいえ', atMs: 1000 },
      { reply: 'refused', utterance: 'いいえ', atMs: 1100 },
    ];
    const clock = { nowMs: 1000 };
    const sleepsMs: number[] = [];
    const useCase = run(session, [], {
      now: () => clock.nowMs,
      sleep: async (milliseconds) => {
        sleepsMs.push(milliseconds);
        clock.nowMs += milliseconds;
      },
      isStopped: () => false,
      captions: [],
    });

    await useCase.requestRecordingConsent();

    expect(sleepsMs).toEqual([]);
  });

  it('handles an unclear reply followed by a refusal without waiting for captions', async () => {
    const session = new FakeSession();
    session.replies = [
      { reply: 'unclear', utterance: 'うーん', atMs: 1000 },
      { reply: 'refused', utterance: 'いいえ', atMs: 1100 },
      { reply: 'refused', utterance: 'いいえ', atMs: 1200 },
    ];
    const clock = { nowMs: 1000 };
    const sleepsMs: number[] = [];
    const useCase = run(session, [], {
      now: () => clock.nowMs,
      sleep: async (milliseconds) => {
        sleepsMs.push(milliseconds);
        clock.nowMs += milliseconds;
      },
      isStopped: () => false,
      captions: [],
    });

    await useCase.requestRecordingConsent();

    expect(sleepsMs).toEqual([]);
  });
});

describe('VoiceConsentSessionRunUseCase cost limit', () => {
  const settle = async (): Promise<void> => {
    await new Promise<void>((resolve) => setImmediate(resolve));
  };

  it('stops the recording when the cost limit ends the voice session', async () => {
    const session = new FakeSession();
    const onCostLimitReached = jest.fn();
    const useCase = run(session, [], {
      costLimitUsd: 0.1,
      isStopped: () => false,
      sleep: async () => {
        session.billed = 120;
      },
      onCostLimitReached,
    });
    await expect(useCase.requestRecordingConsent()).resolves.toBe('granted');
    await settle();
    expect(onCostLimitReached).toHaveBeenCalledTimes(1);
    expect(session.closeCount).toBe(1);
  });

  it('does not stop the recording when the session is closed before the cost limit', async () => {
    const session = new FakeSession();
    const onCostLimitReached = jest.fn();
    const useCase = run(session, [], {
      isStopped: () => false,
      sleep: () => new Promise<void>(() => undefined),
      onCostLimitReached,
    });
    await expect(useCase.requestRecordingConsent()).resolves.toBe('granted');
    await useCase.close();
    await settle();
    expect(onCostLimitReached).not.toHaveBeenCalled();
  });

  it('logs a failed cost-limit stop and still closes the session', async () => {
    const session = new FakeSession();
    const logs: string[] = [];
    const useCase = run(session, [], {
      costLimitUsd: 0.1,
      isStopped: () => false,
      sleep: async () => {
        session.billed = 120;
      },
      onCostLimitReached: async () => {
        throw new Error('stop failed');
      },
      log: (message: string) => {
        logs.push(message);
      },
    });
    await expect(useCase.requestRecordingConsent()).resolves.toBe('granted');
    await settle();
    expect(logs).toContainEqual(
      expect.stringContaining('Cost limit stop failed: Error: stop failed'),
    );
    expect(session.closeCount).toBe(1);
  });
});
