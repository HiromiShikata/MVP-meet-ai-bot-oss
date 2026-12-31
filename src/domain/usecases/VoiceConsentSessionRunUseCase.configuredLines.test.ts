import type { FacilitatorConfig } from '../entities/FacilitatorConfig';
import type {
  VoiceAssistantSessionRepository,
  VoiceConsentReplyEvent,
  VoiceSpeechDelivery,
  VoiceUtterance,
} from './adapter-interfaces/VoiceAssistantSessionRepository';
import {
  RECORDING_CONSENT_QUESTION,
  TRANSCRIPTION_CONSENT_QUESTION,
  VoiceConsentSessionRunUseCase,
} from './VoiceConsentSessionRunUseCase';

class ConfiguredLinesSession implements VoiceAssistantSessionRepository {
  opened: { instructions: string; voice?: string }[] = [];
  spoken: string[] = [];
  replies: (VoiceConsentReplyEvent | null)[] = [];
  emptyReplyCount = 0;
  listener: ((event: VoiceUtterance) => void) | null = null;
  speak = async (
    text: string,
    delivery?: VoiceSpeechDelivery,
  ): Promise<void> => {
    void delivery;
    this.spoken.push(text);
  };
  open = async (input: {
    instructions: string;
    voice?: string;
  }): Promise<void> => {
    this.opened.push(input);
  };
  startReAsk = (): void => undefined;
  participantSpokeSinceReAskStarted = (): boolean => false;
  listenForUtterances = (handler: (event: VoiceUtterance) => void): void => {
    this.listener = handler;
  };
  listenForSpeechActivity = (): void => undefined;
  waitForConsentReply = async (
    timeoutMs: number,
  ): Promise<VoiceConsentReplyEvent | null> => {
    void timeoutMs;
    const reply = this.replies.shift() ?? null;
    if (reply === null && ++this.emptyReplyCount > 1000)
      throw new Error('waited for a consent reply that never comes');
    return reply;
  };
  billedSeconds = (): number => 0;
  close = async (): Promise<void> => undefined;
}

const config: FacilitatorConfig = {
  facilitatorName: 'Facilitator',
  companyName: 'Example Company',
  meetingStartAtMs: 0,
  meetingEndAtMs: 60_000,
  greetingText: '',
  closingText: 'closing',
  agenda: [],
  timeAnnouncementMinutesBeforeEnd: [10, 5],
  botSpeakerName: 'Facilitator',
  internalSpeakerNames: ['Example Host'],
  externalSpeakerNames: ['Guest Taro'],
  voice: 'cedar',
  spokenLines: {
    consentBoth: 'configured recording question',
    consentTranscriptOnly: 'configured transcription question',
    grantedBoth: 'configured granted both',
    grantedTranscriptOnly: 'configured granted transcription only',
    refusedBoth: 'configured refused both',
    notHeard: 'configured not heard',
    stopRequested: 'configured stop requested',
  },
};

const build = (
  session: ConfiguredLinesSession,
  overrides: Partial<
    ConstructorParameters<typeof VoiceConsentSessionRunUseCase>[0]
  > = {},
) =>
  (() => {
    let nowMs = 1_000;
    let sleepCallCount = 0;
    const captions = session.replies
      .filter((reply): reply is VoiceConsentReplyEvent => reply !== null)
      .map(({ utterance }) => ({
        timestamp: 't',
        speaker: 'Guest Taro',
        text: utterance,
      }));
    const useCase = new VoiceConsentSessionRunUseCase({
      session,
      consentRecordRepository: { append: async () => undefined },
      costLimitUsd: 10,
      now: () => nowMs,
      sleep: async (milliseconds) => {
        sleepCallCount += 1;
        nowMs += milliseconds;
      },
      isStopped: () => sleepCallCount > 0,
      log: () => undefined,
      facilitator: config,
      participantDirectory: {
        listOtherParticipantNames: async () => ['Guest Taro'],
        listActiveSpeakerNames: async () => ['Guest Taro'],
      },
      ...overrides,
    });
    for (const caption of captions) useCase.noteCaption(caption);
    const waitForConsentReply = session.waitForConsentReply;
    session.waitForConsentReply = async (timeoutMs) => {
      const reply = await waitForConsentReply.call(session, timeoutMs);
      if (reply !== null) {
        nowMs = Math.max(nowMs, reply.atMs);
        useCase.noteCaption({
          timestamp: 't',
          speaker: 'Guest Taro',
          text: reply.utterance,
        });
      }
      return reply;
    };
    return useCase;
  })();

describe('VoiceConsentSessionRunUseCase configured lines', () => {
  it('passes the configured voice on open and speaks configured consent outcomes', async () => {
    const session = new ConfiguredLinesSession();
    session.replies = [{ reply: 'ok', utterance: 'はい', atMs: 1_001 }];

    await expect(build(session).requestRecordingConsent()).resolves.toBe(
      'granted',
    );

    expect(session.opened[0]).toMatchObject({ voice: 'cedar' });
    expect(session.spoken).toEqual([
      'configured recording question',
      'configured granted both',
    ]);
  });

  it('omits voice from open when the facilitator has no voice', async () => {
    const session = new ConfiguredLinesSession();
    session.replies = [{ reply: 'ok', utterance: 'はい', atMs: 1_001 }];

    await build(session, {
      facilitator: { ...config, voice: undefined },
    }).requestRecordingConsent();

    expect(session.opened[0]).not.toHaveProperty('voice');
  });

  it('falls back to the exported default consent sentences when lines are missing', async () => {
    const session = new ConfiguredLinesSession();
    session.replies = [{ reply: 'ok', utterance: 'はい', atMs: 1_001 }];

    await build(session, {
      facilitator: { ...config, spokenLines: {} },
    }).requestRecordingConsent();

    expect(session.spoken).toEqual([
      RECORDING_CONSENT_QUESTION,
      'ありがとうございます。では開始させていただきます。',
    ]);
  });

  it('uses configured transcription, refusal, and not-heard lines', async () => {
    const session = new ConfiguredLinesSession();
    session.replies = [
      { reply: 'refused', utterance: '録画は結構です', atMs: 1_001 },
      { reply: 'ok', utterance: 'はい', atMs: 1_002 },
    ];

    await expect(build(session).requestRecordingConsent()).resolves.toBe(
      'transcription-only',
    );
    expect(session.spoken).toEqual([
      'configured recording question',
      'configured transcription question',
      'configured granted transcription only',
    ]);

    const unclearSession = new ConfiguredLinesSession();
    unclearSession.replies = [
      { reply: 'unclear', utterance: 'ええと', atMs: 1_001 },
      { reply: 'unclear', utterance: 'わからない', atMs: 1_002 },
      { reply: 'refused', utterance: '結構です', atMs: 1_003 },
    ];
    await expect(
      build(unclearSession, {
        isStopped: () => false,
      }).requestRecordingConsent(),
    ).resolves.toBe('not-granted');
    expect(unclearSession.spoken).toEqual([
      'configured recording question',
      'configured not heard',
      'configured recording question',
      'configured refused both',
    ]);
  });

  it('uses the configured stop reply without changing stop detection', async () => {
    const session = new ConfiguredLinesSession();
    session.replies = [{ reply: 'ok', utterance: 'はい', atMs: 1_001 }];
    const useCase = build(session);
    await useCase.requestRecordingConsent();
    session.listener?.({ utterance: '録画を止めてください', reply: 'unclear' });
    await Promise.resolve();

    expect(session.spoken).toContain('configured stop requested');
  });

  it.each([
    ['approval', 'はい、録画して大丈夫です', 'はい'],
    ['refusal', '録画は結構です', 'はい'],
  ])(
    'ignores an echoed configured question classified as %s',
    async (_label, question, nextReply) => {
      const session = new ConfiguredLinesSession();
      session.replies = [
        { reply: 'unclear', utterance: question, atMs: 1_001 },
        { reply: 'ok', utterance: nextReply, atMs: 1_002 },
      ];
      const useCase = build(session, {
        isStopped: () => false,
        facilitator: { ...config, spokenLines: { consentBoth: question } },
      });

      await expect(useCase.requestRecordingConsent()).resolves.toBe('granted');
      expect(session.spoken).toEqual([question, 'configured granted both']);
    },
  );

  it('keeps the fixed recording failure sentences despite configured lines', async () => {
    const immediateFailure = new ConfiguredLinesSession();
    immediateFailure.replies = [
      { reply: 'ok', utterance: 'はい', atMs: 1_001 },
    ];
    await expect(
      build(immediateFailure, {
        recorder: {
          start: async () => {
            throw new Error('failure');
          },
        },
      }).requestRecordingConsent(),
    ).resolves.toBe('transcription-only');
    expect(immediateFailure.spoken).toContain(
      'ありがとうございます。では文字起こしだけ開始させていただきます。',
    );

    const delayedFailure = new ConfiguredLinesSession();
    delayedFailure.replies = [{ reply: 'ok', utterance: 'はい', atMs: 1_001 }];
    const recorder = {
      start: async () => {
        await new Promise<void>((resolve) => setImmediate(resolve));
        throw new Error('failure');
      },
    };
    await expect(
      build(delayedFailure, {
        recorder,
        isStopped: () => false,
      }).requestRecordingConsent(),
    ).resolves.toBe('transcription-only');
    expect(delayedFailure.spoken).toContain(
      '申し訳ありません。録画は開始できませんでした。文字起こしだけ開始させていただきます。',
    );
  });

  it('exports the unchanged default questions', () => {
    expect(RECORDING_CONSENT_QUESTION).toBe(
      '議事録の作成のために録画と文字起こしを行って良いでしょうか？',
    );
    expect(TRANSCRIPTION_CONSENT_QUESTION).toBe(
      'では文字起こしはよろしいでしょうか？',
    );
  });
});
