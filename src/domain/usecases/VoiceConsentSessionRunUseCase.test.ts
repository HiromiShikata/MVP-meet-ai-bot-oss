import { FacilitatorConfig } from '../entities/FacilitatorConfig';
import {
  VoiceAssistantSessionRepository,
  VoiceConsentReplyEvent,
  VoiceUtterance,
} from './adapter-interfaces/VoiceAssistantSessionRepository';
import { VoiceConsentRecordRepository } from './adapter-interfaces/VoiceConsentRecordRepository';
import {
  RECORDING_CONSENT_QUESTION,
  TRANSCRIPTION_CONSENT_QUESTION,
  VoiceConsentSessionRunUseCase,
  isStopRecordingRequest,
} from './VoiceConsentSessionRunUseCase';

class FakeSession implements VoiceAssistantSessionRepository {
  opened: { instructions: string }[] = [];
  spoken: string[] = [];
  replies: (VoiceConsentReplyEvent | null)[] = [
    { reply: 'ok', utterance: 'はい', atMs: 1200 },
  ];
  closeCount = 0;
  billed = 0;
  listener: ((event: VoiceUtterance) => void) | null = null;
  speechListener: (() => void) | null = null;
  listenForUtterances = (handler: (event: VoiceUtterance) => void): void => {
    this.listener = handler;
  };
  listenForSpeechActivity = (handler: () => void): void => {
    this.speechListener = handler;
  };
  open = async (input: { instructions: string }): Promise<void> => {
    this.opened.push(input);
  };
  speak = async (text: string): Promise<void> => {
    this.spoken.push(text);
  };
  waitForConsentReply = async (): Promise<VoiceConsentReplyEvent | null> =>
    this.replies.shift() ?? null;
  billedSeconds = (): number => this.billed;
  close = async (): Promise<void> => {
    this.closeCount += 1;
  };
}

type CaptionFixture = { speaker: string | null; text: string };

const run = (
  session: FakeSession,
  records: unknown[] = [],
  overrides: Partial<{
    now: () => number;
    sleep: (ms: number) => Promise<void>;
    isStopped: () => boolean;
    costLimitUsd: number;
    onStopRequested: () => void;
    facilitator: FacilitatorConfig | null;
    captions: CaptionFixture[];
  }> = {},
) => {
  const useCase = new VoiceConsentSessionRunUseCase({
    session,
    consentRecordRepository: {
      append: async (record) => {
        records.push(record);
      },
    } as VoiceConsentRecordRepository,
    costLimitUsd: overrides.costLimitUsd ?? 10,
    now: overrides.now ?? (() => 1000),
    sleep: overrides.sleep ?? (async () => undefined),
    isStopped: overrides.isStopped ?? (() => false),
    onStopRequested: overrides.onStopRequested,
    log: () => undefined,
    facilitator: overrides.facilitator ?? {
      ...internalFacilitator,
      greetingText: '',
    },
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
    expect(session.spoken).toHaveLength(2);
    expect(session.closeCount).toBe(1);
  });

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
  it('asks the transcription question after a refusal and returns transcription-only on an ok', async () => {
    const session = new FakeSession();
    session.replies = [
      { reply: 'refused', utterance: '録画は嫌です', atMs: 1100 },
      { reply: 'ok', utterance: '文字起こしはいいです', atMs: 1200 },
    ];
    const records: { question: string; state: { phase: string } }[] = [];
    const useCase = run(session, records as unknown[]);
    await expect(useCase.requestRecordingConsent()).resolves.toBe(
      'transcription-only',
    );
    expect(session.spoken).toEqual([
      RECORDING_CONSENT_QUESTION,
      TRANSCRIPTION_CONSENT_QUESTION,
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

  it('returns not-granted when both recording and transcription are refused', async () => {
    const session = new FakeSession();
    session.replies = [
      { reply: 'refused', utterance: 'いいえ', atMs: 1100 },
      { reply: 'refused', utterance: 'いいえ', atMs: 1200 },
    ];
    const useCase = run(session);
    await expect(useCase.requestRecordingConsent()).resolves.toBe(
      'not-granted',
    );
    expect(session.spoken).toEqual([
      RECORDING_CONSENT_QUESTION,
      TRANSCRIPTION_CONSENT_QUESTION,
    ]);
  });

  it('gives the facilitator name and robot identity from the configuration', async () => {
    const session = new FakeSession();
    const useCase = new VoiceConsentSessionRunUseCase({
      session,
      consentRecordRepository: { append: async () => undefined },
      costLimitUsd: 10,
      now: () => 1000,
      sleep: async () => undefined,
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
});

describe('VoiceConsentSessionRunUseCase after consent', () => {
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
      });
      await expect(useCase.requestRecordingConsent()).resolves.toBe('granted');
      session.listener?.({
        utterance: testCase.utterance,
        reply: testCase.reply,
      });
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
      sleep: async () => undefined,
      isStopped: () => false,
      log: () => undefined,
      facilitator,
    });
    useCase.noteCaption(guestAnswerCaption);
    await useCase.requestRecordingConsent();
    expect(session.spoken[0]).toBe(facilitator.greetingText);
    expect(session.spoken[1]).toBe(RECORDING_CONSENT_QUESTION);
  });

  it('announces the remaining time and the closing from the tick, once each, and stops after close', async () => {
    const session = new FakeSession();
    let nowMs = 0;
    const useCase = new VoiceConsentSessionRunUseCase({
      session,
      consentRecordRepository: { append: async () => undefined },
      costLimitUsd: 10,
      now: () => nowMs,
      sleep: async () => undefined,
      isStopped: () => false,
      log: () => undefined,
      facilitator,
    });
    useCase.noteCaption(guestAnswerCaption);
    await useCase.requestRecordingConsent();
    session.speechListener?.();
    nowMs = 10 * 60000 + 1;
    await useCase.tickFacilitation();
    nowMs = 15 * 60000 + 1;
    await useCase.tickFacilitation();
    nowMs = 20 * 60000;
    await useCase.tickFacilitation();
    expect(session.spoken.slice(2)).toEqual([
      expect.stringContaining('残り約10分'),
      expect.stringContaining('残り約5分'),
      facilitator.closingText,
    ]);
    await useCase.close();
    nowMs = 20 * 60000 + 1;
    await useCase.tickFacilitation();
    expect(session.spoken).toHaveLength(5);
  });

  it('hands off the agenda item when a participant asks for the next agenda item', async () => {
    const session = new FakeSession();
    const useCase = new VoiceConsentSessionRunUseCase({
      session,
      consentRecordRepository: { append: async () => undefined },
      costLimitUsd: 10,
      now: () => 0,
      sleep: async () => undefined,
      isStopped: () => false,
      log: () => undefined,
      facilitator,
    });
    useCase.noteCaption(guestAnswerCaption);
    await useCase.requestRecordingConsent();
    session.listener?.({
      utterance: '次の議題に進みましょう',
      reply: 'unclear',
    });
    await useCase.tickFacilitation();
    expect(session.spoken).toContain('次は二つ目の議題です。');
  });

  it('keeps transcription-only running and stops it when a participant asks to stop transcription', async () => {
    const session = new FakeSession();
    session.replies = [
      { reply: 'refused', utterance: '録画は嫌です', atMs: 1100 },
      { reply: 'ok', utterance: '文字起こしはいいです', atMs: 1200 },
    ];
    const stops: number[] = [];
    const useCase = run(session, [], { onStopRequested: () => stops.push(1) });
    await expect(useCase.requestRecordingConsent()).resolves.toBe(
      'transcription-only',
    );
    expect(session.closeCount).toBe(0);
    session.listener?.({
      utterance: '文字起こしを止めてください',
      reply: 'unclear',
    });
    expect(stops).toEqual([1]);
  });
});

describe('isStopRecordingRequest', () => {
  it.each([
    ['録画を止めてください', true],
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
