import { OpenAiGptLiveVoiceAssistantSessionRepository } from './OpenAiGptLiveVoiceAssistantSessionRepository';
import { GptLiveAudioTransport } from './GptLiveAudioTransport';
import {
  TRANSCRIPTION_CONSENT_QUESTION,
  VoiceConsentSessionRunUseCase,
} from '../../domain/usecases/VoiceConsentSessionRunUseCase';

type CaptionRow = { speaker: string | null; text: string };

type ConsentOptions = {
  rows?: CaptionRow[];
  recorderStartDelayMs?: number;
  appendDelayMs?: number;
  countDelayMs?: number;
  listDelayMs?: number;
  readDelayMs?: number;
};

class FakeTransport implements GptLiveAudioTransport {
  handler: ((event: Record<string, unknown>) => void) | null = null;
  events: Record<string, unknown>[] = [];
  setOutputMuted = (): void => undefined;
  billedSeconds = (): number => 0;
  createSdpOffer = async (): Promise<string> => 'offer-sdp';
  applySdpAnswer = async (): Promise<void> => {
    this.handler?.({ type: 'session.started' });
  };
  sendEvent = (event: Record<string, unknown>): void => {
    this.events.push({ ...event, sentAtMs: Date.now() });
    if (event.type === 'session.instructions.append') {
      setTimeout(
        () =>
          this.handler?.({
            type: 'session.instructions.appended',
            client_event_id: event.event_id,
          }),
        300,
      );
    }
    if (event.type === 'session.close')
      this.handler?.({ type: 'session.closed' });
  };
  onEvent = (handler: (event: Record<string, unknown>) => void): void => {
    this.handler = handler;
  };
  close = async (): Promise<void> => undefined;
  emit = (type: string, delta?: string): void => {
    this.handler?.({ type, delta });
  };
  latestInstruction = (): Record<string, unknown> => {
    const instruction = [...this.events]
      .reverse()
      .find((event) => event.type === 'session.instructions.append');
    if (instruction === undefined) throw new Error('instruction was not sent');
    return instruction;
  };
}

type ConsentSetup = {
  transport: FakeTransport;
  consent: Promise<string>;
  recorderStarts: number[];
  events: Record<string, unknown>[];
  rows: CaptionRow[];
  stop: () => Promise<void>;
};

const startConsent = (options: ConsentOptions = {}): ConsentSetup => {
  const transport = new FakeTransport();
  const events: Record<string, unknown>[] = [];
  const recorderStarts: number[] = [];
  const rows = options.rows ?? [];
  const delay = (milliseconds: number): Promise<void> =>
    new Promise((resolve) => setTimeout(resolve, milliseconds));
  const session = new OpenAiGptLiveVoiceAssistantSessionRepository({
    fetch: async () =>
      ({
        ok: true,
        status: 200,
        json: async () => ({ transport: { sdp: 'answer-sdp' } }),
      }) as Response,
    readApiKey: () => 'test-key',
    transport,
    logError: jest.fn(),
    recordEvent: (event) => events.push(event),
  });
  let stopped = false;
  const useCase = new VoiceConsentSessionRunUseCase({
    session,
    consentRecordRepository: {
      append: async () => delay(options.appendDelayMs ?? 3000),
    },
    costLimitUsd: 10,
    now: () => Date.now(),
    sleep: delay,
    isStopped: () => stopped,
    log: () => undefined,
    recorder: {
      start: async () => {
        recorderStarts.push(Date.now());
        await delay(options.recorderStartDelayMs ?? 5000);
      },
    },
    facilitator: {
      facilitatorName: 'Meeting Host',
      companyName: 'Meeting Organization',
      meetingStartAtMs: Date.now(),
      meetingEndAtMs: Date.now() + 3600000,
      greetingText: '',
      closingText: 'Thank you.',
      agenda: [],
      timeAnnouncementMinutesBeforeEnd: [10, 5],
      botSpeakerName: 'Meeting Host',
      internalSpeakerNames: ['Internal Participant'],
      externalSpeakerNames: ['External Participant'],
    },
    participantDirectory: {
      listOtherParticipantNames: async () => {
        await delay(options.listDelayMs ?? 100);
        return ['External Participant'];
      },
      listActiveSpeakerNames: async () => {
        await delay(options.listDelayMs ?? 100);
        return [];
      },
      countOtherParticipants: async () => {
        await delay(options.countDelayMs ?? 700);
        return 1;
      },
      readUnfinalizedCaptionRows: async () => {
        await delay(options.readDelayMs ?? 100);
        return rows;
      },
    } as never,
  });
  const consent = useCase.requestRecordingConsent();
  return {
    transport,
    consent,
    recorderStarts,
    events,
    rows,
    stop: async () => {
      stopped = true;
      await jest.advanceTimersByTimeAsync(60000);
      await consent.catch(() => undefined);
    },
  };
};

const finishBotVoice = async (transport: FakeTransport): Promise<void> => {
  await jest.advanceTimersByTimeAsync(400);
  transport.emit('local.output_speech.started');
  await jest.advanceTimersByTimeAsync(100);
  transport.emit('local.output_speech.stopped');
  await jest.advanceTimersByTimeAsync(1500);
};

const answer = async (
  transport: FakeTransport,
  utterance: string,
  rows: CaptionRow[],
  options: { deltaAfterStopMs?: number; textAfterStopMs?: number } = {},
): Promise<number> => {
  transport.emit('local.input_speech.started');
  if (options.textAfterStopMs === undefined) {
    transport.emit('session.input_transcript.delta', utterance);
  }
  if (options.deltaAfterStopMs !== undefined) {
    transport.emit('local.input_speech.stopped');
    await jest.advanceTimersByTimeAsync(options.deltaAfterStopMs);
    transport.emit('session.input_transcript.delta', '。');
    rows[0] = { speaker: 'External Participant', text: utterance + '。' };
    return Date.now();
  }
  transport.emit('local.input_speech.stopped');
  if (options.textAfterStopMs !== undefined) {
    await jest.advanceTimersByTimeAsync(options.textAfterStopMs);
    transport.emit('session.input_transcript.delta', utterance);
    rows[0] = { speaker: 'External Participant', text: utterance };
    return Date.now();
  }
  rows[0] = { speaker: 'External Participant', text: utterance };
  return Date.now();
};

const replyInstruction = (
  transport: FakeTransport,
  expected: string,
  eventIndex: number,
): Record<string, unknown> | undefined =>
  transport.events
    .slice(eventIndex)
    .find(
      (event) =>
        event.type === 'session.instructions.append' &&
        String(event.content).includes(expected),
    );

describe('voice consent reply timing', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it.each([
    {
      name: 'recording refusal asks the transcription question',
      answers: ['いいえ、録画は結構です'],
      expected: TRANSCRIPTION_CONSENT_QUESTION,
    },
    {
      name: 'both refusals receive the refusal reply',
      answers: ['いいえ、録画も文字起こしも結構です'],
      expected:
        '承知いたしました。録画も文字起こしもいたしません。それでは失礼いたします。',
    },
    {
      name: 'stop request receives the stop reply',
      answers: ['録画をやめてください'],
      expected:
        '承知いたしました。録画と文字起こしを止めて、これまでの記録も削除いたします。',
    },
    {
      name: 'long recording consent receives the recording acknowledgement',
      answers: ['はい、お願いします'],
      expected: 'ありがとうございます。では開始させていただきます。',
    },
    {
      name: 'short recording consent receives the recording acknowledgement',
      answers: ['はい'],
      expected: 'ありがとうございます。では開始させていただきます。',
    },
    {
      name: 'long transcription consent receives the transcription acknowledgement',
      answers: ['いいえ、録画は結構です', 'はい、文字起こしは大丈夫です'],
      expected:
        'ありがとうございます。では文字起こしだけ開始させていただきます。',
    },
    {
      name: 'short transcription consent receives the transcription acknowledgement',
      answers: ['いいえ、録画は結構です', 'はい'],
      expected:
        'ありがとうございます。では文字起こしだけ開始させていただきます。',
    },
    {
      name: 'transcription refusal receives the refusal reply',
      answers: ['いいえ、録画は結構です', 'いいえ'],
      expected:
        '承知いたしました。録画も文字起こしもいたしません。それでは失礼いたします。',
    },
  ])(
    '$name within 800 ms after the last signal',
    async ({ answers, expected }) => {
      const setup = startConsent();
      await jest.advanceTimersByTimeAsync(10);
      for (const [index, utterance] of answers.entries()) {
        await finishBotVoice(setup.transport);
        const eventIndex = setup.transport.events.length;
        const stoppedAtMs = await answer(
          setup.transport,
          utterance,
          setup.rows,
        );
        await jest.advanceTimersByTimeAsync(800);
        const instruction = replyInstruction(
          setup.transport,
          expected,
          eventIndex,
        );
        expect(instruction).toBeDefined();
        expect(Number(instruction?.sentAtMs) - stoppedAtMs).toBeLessThanOrEqual(
          800,
        );
        expect(
          Number(instruction?.sentAtMs) - stoppedAtMs,
        ).toBeGreaterThanOrEqual(0);
        if (index < answers.length - 1) {
          expect(setup.transport.latestInstruction().content).toContain(
            TRANSCRIPTION_CONSENT_QUESTION,
          );
        }
      }
      await setup.stop();
    },
  );

  it.each([
    { name: 'punctuation delta', options: { deltaAfterStopMs: 200 } },
    { name: 'transcript text', options: { textAfterStopMs: 200 } },
  ])('$name is timed from the later transcript signal', async ({ options }) => {
    const setup = startConsent();
    await jest.advanceTimersByTimeAsync(10);
    await finishBotVoice(setup.transport);
    await answer(setup.transport, 'いいえ、録画は結構です', setup.rows);
    await jest.advanceTimersByTimeAsync(800);
    await finishBotVoice(setup.transport);
    const eventIndex = setup.transport.events.length;
    const stoppedAtMs = await answer(
      setup.transport,
      'はい、文字起こしは大丈夫です',
      setup.rows,
      options,
    );
    await jest.advanceTimersByTimeAsync(800);
    const instruction = replyInstruction(
      setup.transport,
      'ありがとうございます。では文字起こしだけ開始させていただきます。',
      eventIndex,
    );
    expect(instruction).toBeDefined();
    expect(Number(instruction?.sentAtMs) - stoppedAtMs).toBeLessThanOrEqual(
      800,
    );
    expect(Number(instruction?.sentAtMs) - stoppedAtMs).toBeGreaterThanOrEqual(
      0,
    );
    await setup.stop();
  });

  it('does not decide consent while speech continues and uses the combined answer', async () => {
    const setup = startConsent();
    await jest.advanceTimersByTimeAsync(10);
    await finishBotVoice(setup.transport);
    setup.rows.push({ speaker: 'External Participant', text: 'はい' });
    setup.transport.emit('local.input_speech.started');
    setup.transport.emit('session.input_transcript.delta', 'はい');
    await jest.advanceTimersByTimeAsync(12000);
    expect(setup.recorderStarts).toHaveLength(0);
    setup.transport.emit(
      'session.input_transcript.delta',
      'あ、やっぱり録画はやめてください',
    );
    setup.rows[0] = {
      speaker: 'External Participant',
      text: 'はいあ、やっぱり録画はやめてください',
    };
    setup.transport.emit('local.input_speech.stopped');
    await jest.advanceTimersByTimeAsync(800);
    expect(setup.recorderStarts).toHaveLength(0);
    await setup.stop();
  });

  it('does not decide consent during a resumed answer when its row was already visible', async () => {
    const setup = startConsent();
    await jest.advanceTimersByTimeAsync(10);
    await finishBotVoice(setup.transport);
    setup.rows.push({ speaker: 'External Participant', text: 'はい' });
    setup.transport.emit('local.input_speech.started');
    setup.transport.emit('session.input_transcript.delta', 'はい');
    await jest.advanceTimersByTimeAsync(500);
    setup.transport.emit('local.input_speech.started');
    setup.transport.emit(
      'session.input_transcript.delta',
      'あ、やっぱり録画はやめてください',
    );
    setup.rows[0] = {
      speaker: 'External Participant',
      text: 'はいあ、やっぱり録画はやめてください',
    };
    await jest.advanceTimersByTimeAsync(1500);
    expect(setup.recorderStarts).toHaveLength(0);
    setup.transport.emit('local.input_speech.stopped');
    await jest.advanceTimersByTimeAsync(800);
    expect(setup.recorderStarts).toHaveLength(0);
    await setup.stop();
  });

  it('waits for the second stop before granting resumed consent', async () => {
    const setup = startConsent();
    await jest.advanceTimersByTimeAsync(10);
    await finishBotVoice(setup.transport);
    setup.rows.push({ speaker: 'External Participant', text: 'はい' });
    setup.transport.emit('local.input_speech.started');
    setup.transport.emit('session.input_transcript.delta', 'はい');
    setup.transport.emit('local.input_speech.stopped');
    await jest.advanceTimersByTimeAsync(500);
    setup.transport.emit('local.input_speech.started');
    setup.transport.emit('session.input_transcript.delta', 'お願いします');
    setup.rows[0] = {
      speaker: 'External Participant',
      text: 'はいお願いします',
    };
    await jest.advanceTimersByTimeAsync(1500);
    expect(setup.recorderStarts).toHaveLength(0);
    const secondStoppedAtMs = Date.now();
    setup.transport.emit('local.input_speech.stopped');
    await jest.advanceTimersByTimeAsync(800);
    expect(setup.recorderStarts).toHaveLength(1);
    expect(setup.recorderStarts[0] - secondStoppedAtMs).toBeLessThanOrEqual(
      800,
    );
    await setup.stop();
  });

  it('records reply timing events without spoken text', async () => {
    const setup = startConsent();
    await jest.advanceTimersByTimeAsync(10);
    await finishBotVoice(setup.transport);
    const answerStartedAtMs = Date.now();
    const eventIndex = setup.transport.events.length;
    const stoppedAtMs = await answer(
      setup.transport,
      'はい、お願いします',
      setup.rows,
    );
    await jest.advanceTimersByTimeAsync(800);
    const reply = replyInstruction(
      setup.transport,
      'ありがとうございます。では開始させていただきます。',
      eventIndex,
    );
    expect(reply).toBeDefined();
    const replySentAtMs = Number(reply?.sentAtMs);
    const replyEvents = setup.events.filter(
      (event) =>
        [
          'local.consent_reply.settled',
          'local.instruction.sent',
          'local.instruction.accepted',
        ].includes(String(event.type)) &&
        Number(event.atMs) >= answerStartedAtMs,
    );
    expect(replyEvents).toHaveLength(3);
    expect(replyEvents.map((event) => event.type)).toEqual([
      'local.consent_reply.settled',
      'local.instruction.sent',
      'local.instruction.accepted',
    ]);
    for (const event of replyEvents) {
      expect(Object.keys(event).sort()).toEqual(['atMs', 'type']);
      expect(typeof event.atMs).toBe('number');
    }
    const settledAtMs = Number(replyEvents[0].atMs);
    expect(settledAtMs).toBeGreaterThanOrEqual(stoppedAtMs);
    expect(settledAtMs).toBeLessThanOrEqual(replySentAtMs);
    expect(Number(replyEvents[1].atMs)).toBe(replySentAtMs);
    expect(Number(replyEvents[2].atMs) - Number(replyEvents[1].atMs)).toBe(300);
    expect(setup.events.filter((event) => event.atMs !== undefined)).toEqual(
      expect.arrayContaining(replyEvents),
    );
    expect(
      replyEvents.some((event) => JSON.stringify(event).includes('はい')),
    ).toBe(false);
    expect(answerStartedAtMs).toBeLessThanOrEqual(stoppedAtMs);
    await setup.stop();
  });

  it('does not grant when a resumed answer refuses', async () => {
    const setup = startConsent();
    await jest.advanceTimersByTimeAsync(10);
    await finishBotVoice(setup.transport);
    setup.rows.push({ speaker: 'External Participant', text: 'はい' });
    setup.transport.emit('local.input_speech.started');
    setup.transport.emit('session.input_transcript.delta', 'はい');
    setup.transport.emit('local.input_speech.stopped');
    await jest.advanceTimersByTimeAsync(500);
    setup.transport.emit('local.input_speech.started');
    setup.transport.emit(
      'session.input_transcript.delta',
      'あ、やっぱり録画はやめてください',
    );
    setup.rows[0] = {
      speaker: 'External Participant',
      text: 'はいあ、やっぱり録画はやめてください',
    };
    await jest.advanceTimersByTimeAsync(1000);
    setup.transport.emit('local.input_speech.stopped');
    await jest.advanceTimersByTimeAsync(800);
    expect(setup.recorderStarts).toHaveLength(0);
    await jest.advanceTimersByTimeAsync(5000);
    expect(setup.recorderStarts).toHaveLength(0);
    await setup.stop();
  });

  it('asks the transcription question when a resumed answer takes back the yes', async () => {
    const setup = startConsent();
    await jest.advanceTimersByTimeAsync(10);
    await finishBotVoice(setup.transport);
    setup.transport.emit('local.input_speech.started');
    setup.transport.emit('session.input_transcript.delta', 'はい');
    setup.rows[0] = { speaker: 'External Participant', text: 'はい' };
    setup.transport.emit('local.input_speech.stopped');
    await jest.advanceTimersByTimeAsync(500);
    setup.transport.emit('local.input_speech.started');
    setup.transport.emit(
      'session.input_transcript.delta',
      'いや、やっぱり結構です',
    );
    setup.rows[0] = {
      speaker: 'External Participant',
      text: 'はいいや、やっぱり結構です',
    };
    await jest.advanceTimersByTimeAsync(1000);
    const eventIndex = setup.transport.events.length;
    setup.transport.emit('local.input_speech.stopped');
    await jest.advanceTimersByTimeAsync(800);
    expect(setup.recorderStarts).toHaveLength(0);
    expect(
      replyInstruction(
        setup.transport,
        TRANSCRIPTION_CONSENT_QUESTION,
        eventIndex,
      ),
    ).toBeDefined();
    await setup.stop();
  });

  it('does not grant transcription when a resumed answer takes back the yes', async () => {
    const setup = startConsent();
    await jest.advanceTimersByTimeAsync(10);
    await finishBotVoice(setup.transport);
    await answer(setup.transport, 'いいえ、録画は結構です', setup.rows);
    await jest.advanceTimersByTimeAsync(800);
    await finishBotVoice(setup.transport);
    setup.transport.emit('local.input_speech.started');
    setup.transport.emit('session.input_transcript.delta', 'はい');
    setup.rows[0] = { speaker: 'External Participant', text: 'はい' };
    setup.transport.emit('local.input_speech.stopped');
    await jest.advanceTimersByTimeAsync(500);
    setup.transport.emit('local.input_speech.started');
    setup.transport.emit(
      'session.input_transcript.delta',
      'いや、やっぱり結構です',
    );
    setup.rows[0] = {
      speaker: 'External Participant',
      text: 'はいいや、やっぱり結構です',
    };
    await jest.advanceTimersByTimeAsync(1000);
    const eventIndex = setup.transport.events.length;
    setup.transport.emit('local.input_speech.stopped');
    await jest.advanceTimersByTimeAsync(800);
    expect(
      replyInstruction(
        setup.transport,
        '承知いたしました。録画も文字起こしもいたしません。それでは失礼いたします。',
        eventIndex,
      ),
    ).toBeDefined();
    expect(
      setup.transport.events.some(
        (event) =>
          event.type === 'session.instructions.append' &&
          String(event.content).includes(
            'では文字起こしだけ開始させていただきます',
          ),
      ),
    ).toBe(false);
    await setup.stop();
  });

  it('does not grant a yes whose continuation ended before the speaker was confirmed', async () => {
    const setup = startConsent();
    await jest.advanceTimersByTimeAsync(10);
    await finishBotVoice(setup.transport);
    setup.transport.emit('local.input_speech.started');
    setup.transport.emit('session.input_transcript.delta', 'はい');
    setup.transport.emit('local.input_speech.stopped');
    await jest.advanceTimersByTimeAsync(600);
    setup.transport.emit('local.input_speech.started');
    setup.transport.emit(
      'session.input_transcript.delta',
      'いや、やっぱり結構です',
    );
    await jest.advanceTimersByTimeAsync(300);
    setup.transport.emit('local.input_speech.stopped');
    await jest.advanceTimersByTimeAsync(600);
    setup.rows[0] = {
      speaker: 'External Participant',
      text: 'はいいや、やっぱり結構です',
    };
    const eventIndex = setup.transport.events.length;
    await jest.advanceTimersByTimeAsync(1500);
    expect(setup.recorderStarts).toHaveLength(0);
    expect(
      replyInstruction(
        setup.transport,
        TRANSCRIPTION_CONSENT_QUESTION,
        eventIndex,
      ),
    ).toBeDefined();
    await setup.stop();
  });

  it('grants the first answer when resumed speech has no words', async () => {
    const setup = startConsent();
    await jest.advanceTimersByTimeAsync(10);
    await finishBotVoice(setup.transport);
    setup.rows.push({ speaker: 'External Participant', text: 'はい' });
    setup.transport.emit('local.input_speech.started');
    setup.transport.emit('session.input_transcript.delta', 'はい');
    setup.transport.emit('local.input_speech.stopped');
    await jest.advanceTimersByTimeAsync(500);
    setup.transport.emit('local.input_speech.started');
    await jest.advanceTimersByTimeAsync(1500);
    expect(setup.recorderStarts).toHaveLength(0);
    const secondStoppedAtMs = Date.now();
    setup.transport.emit('local.input_speech.stopped');
    await jest.advanceTimersByTimeAsync(1500);
    expect(setup.recorderStarts).toHaveLength(1);
    expect(setup.recorderStarts[0] - secondStoppedAtMs).toBeLessThanOrEqual(
      1500,
    );
    await setup.stop();
  });

  it('sends the reply when persistence and recorder start never finish in time', async () => {
    const setup = startConsent({
      appendDelayMs: 20000,
      recorderStartDelayMs: 20000,
    });
    await jest.advanceTimersByTimeAsync(10);
    await finishBotVoice(setup.transport);
    const eventIndex = setup.transport.events.length;
    const stoppedAtMs = await answer(setup.transport, 'はい', setup.rows);
    await jest.advanceTimersByTimeAsync(800);
    const instruction = replyInstruction(
      setup.transport,
      'ありがとうございます。では開始させていただきます。',
      eventIndex,
    );
    expect(instruction).toBeDefined();
    expect(Number(instruction?.sentAtMs) - stoppedAtMs).toBeLessThanOrEqual(
      800,
    );
    await setup.stop();
  });
});
