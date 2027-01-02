import { FacilitatorConfig } from '../entities/FacilitatorConfig';
import { VoiceAssistantSessionRepository } from './adapter-interfaces/VoiceAssistantSessionRepository';
import { VoiceConsentSessionRunUseCase } from './VoiceConsentSessionRunUseCase';

type CaptionRow = { speaker: string | null; text: string };

class FakeSession implements VoiceAssistantSessionRepository {
  readonly spoken: string[] = [];
  readonly opened: string[] = [];
  replies: { reply: 'ok' | 'refused'; utterance: string; atMs: number }[] = [];
  closed = false;

  open = async (input: { instructions: string }): Promise<void> => {
    this.opened.push(input.instructions);
  };
  startReAsk = (): void => undefined;
  participantSpokeSinceReAskStarted = (): boolean => false;
  speak = async (text: string): Promise<void> => {
    this.spoken.push(text);
  };
  beginExclusiveSpeech = (): void => undefined;
  endExclusiveSpeech = (): void => undefined;
  appendInstructions = (): void => undefined;
  waitForConsentReply = (
    timeoutMs: number,
  ): Promise<{
    reply: 'ok' | 'refused';
    utterance: string;
    atMs: number;
  } | null> =>
    new Promise((resolve) => {
      const reply = this.replies.shift();
      if (reply !== undefined) {
        resolve(reply);
        return;
      }
      setTimeout(() => resolve(null), timeoutMs);
    });
  listenForUtterances = (): void => undefined;
  listenForSpeechActivity = (): void => undefined;
  billedSeconds = (): number => 0;
  isClosed = (): boolean => this.closed;
  close = async (): Promise<void> => {
    this.closed = true;
  };
}

const facilitator: FacilitatorConfig = {
  facilitatorName: 'Facilitator',
  companyName: 'Meeting Organization',
  meetingStartAtMs: 0,
  meetingEndAtMs: 3600000,
  greetingText: '',
  closingText: '',
  agenda: [],
  timeAnnouncementMinutesBeforeEnd: [],
  botSpeakerName: 'Facilitator',
  internalSpeakerNames: ['Internal Speaker'],
  externalSpeakerNames: ['Guest Speaker'],
};

const createUseCase = (
  session: FakeSession,
  rows: CaptionRow[],
  countOtherParticipants: () => Promise<number | null> = async () => 1,
) => {
  let nowMs = 1000;
  let recorderStartCount = 0;
  const useCase = new VoiceConsentSessionRunUseCase({
    session,
    consentRecordRepository: { append: async () => undefined },
    costLimitUsd: 10,
    now: () => nowMs,
    sleep: async (milliseconds) => {
      nowMs += Math.max(milliseconds, 10000);
    },
    isStopped: () => false,
    log: () => undefined,
    facilitator,
    recorder: {
      start: async () => {
        recorderStartCount += 1;
      },
    },
    participantDirectory: {
      listOtherParticipantNames: async () => ['Guest Speaker'],
      listActiveSpeakerNames: async () => [],
      countOtherParticipants,
      readUnfinalizedCaptionRows: async () => rows,
    } as never,
  });
  return { useCase, getRecorderStartCount: () => recorderStartCount };
};

describe('VoiceConsentSessionRunUseCase reply timing safety', () => {
  it.each([
    {
      name: 'internal caption row',
      rows: [{ speaker: 'Internal Speaker', text: 'はい' }],
    },
    {
      name: 'same answer from two speakers',
      rows: [
        { speaker: 'Internal Speaker', text: 'はい' },
        { speaker: 'Guest Speaker', text: 'はい' },
      ],
    },
    { name: 'no caption row', rows: [] },
  ])('$name never grants recording consent', async ({ rows }) => {
    const session = new FakeSession();
    session.replies = [{ reply: 'ok', utterance: 'はい', atMs: 1200 }];
    const setup = createUseCase(session, rows);

    await expect(setup.useCase.requestRecordingConsent()).resolves.toBe(
      'not-granted',
    );
    expect(setup.getRecorderStartCount()).toBe(0);
  });

  it('grants recording consent only for an external growing row', async () => {
    const session = new FakeSession();
    session.replies = [{ reply: 'ok', utterance: 'はい', atMs: 1200 }];
    const setup = createUseCase(session, [
      { speaker: 'Guest Speaker', text: 'はい' },
    ]);

    await expect(setup.useCase.requestRecordingConsent()).resolves.toBe(
      'granted',
    );
    expect(setup.getRecorderStartCount()).toBe(1);
  });

  it('does not speak a recording acknowledgement while the external speaker is unidentified', async () => {
    const session = new FakeSession();
    session.replies = [{ reply: 'ok', utterance: 'はい', atMs: 1200 }];
    const setup = createUseCase(session, []);

    await expect(setup.useCase.requestRecordingConsent()).resolves.toBe(
      'not-granted',
    );
    expect(setup.getRecorderStartCount()).toBe(0);
    expect(session.spoken).not.toContain(
      'ありがとうございます。では開始させていただきます。',
    );
  });

  it('stops within three seconds after everyone leaves', async () => {
    jest.useFakeTimers();
    try {
      const session = new FakeSession();
      const setup = createUseCase(
        session,
        [],
        async () => new Promise((resolve) => setTimeout(() => resolve(0), 700)),
      );
      const startedAtMs = Date.now();
      const consent = setup.useCase.requestRecordingConsent();
      await jest.advanceTimersByTimeAsync(3000);

      await expect(consent).resolves.toBe('not-granted');
      expect(Date.now() - startedAtMs).toBeLessThanOrEqual(3000);
    } finally {
      jest.useRealTimers();
    }
  });

  it.each([
    {
      name: 'a participant count that never resolves',
      count: () => new Promise<number | null>(() => undefined),
    },
    {
      name: 'a participant count that rejects',
      count: async () => {
        throw new Error('count failed');
      },
    },
  ])('$name does not delay a refusal reply', async ({ count }) => {
    jest.useFakeTimers();
    try {
      const session = new FakeSession();
      session.replies = [{ reply: 'refused', utterance: 'いいえ', atMs: 1200 }];
      const setup = createUseCase(session, [], count);
      const consent = setup.useCase.requestRecordingConsent();
      const result = Promise.race([
        consent.catch(() => 'rejected'),
        new Promise<string>((resolve) =>
          setTimeout(() => resolve('timed out'), 800),
        ),
      ]);
      await jest.advanceTimersByTimeAsync(800);
      await expect(result).resolves.toBe('not-granted');
    } finally {
      jest.useRealTimers();
    }
  });
});
