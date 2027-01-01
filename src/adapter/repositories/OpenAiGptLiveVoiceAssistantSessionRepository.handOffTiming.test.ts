import { FacilitationRunUseCase } from '../../domain/usecases/FacilitationRunUseCase';
import { FacilitatorConfig } from '../../domain/entities/FacilitatorConfig';
import { OpenAiGptLiveVoiceAssistantSessionRepository } from './OpenAiGptLiveVoiceAssistantSessionRepository';
import { GptLiveAudioTransport } from './GptLiveAudioTransport';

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
    this.events.push(event);
  };
  onEvent = (handler: (event: Record<string, unknown>) => void): void => {
    this.handler = handler;
  };
  close = async (): Promise<void> => undefined;
}

const response = (body: unknown): Response =>
  ({ ok: true, status: 200, json: async () => body }) as Response;

const buildRepository = (transport: FakeTransport) =>
  new OpenAiGptLiveVoiceAssistantSessionRepository({
    fetch: async () => response({ transport: { sdp: 'answer-sdp' } }),
    readApiKey: () => 'test-key',
    transport,
    logError: jest.fn(),
  });

const config: FacilitatorConfig = {
  facilitatorName: 'Facilitator',
  companyName: 'Company',
  meetingStartAtMs: 0,
  meetingEndAtMs: 30 * 60000,
  greetingText: 'Greeting',
  closingText: 'Closing',
  agenda: [
    { title: 'First item', handOffText: 'First hand-off' },
    { title: 'Second item', handOffText: 'Second hand-off' },
  ],
  timeAnnouncementMinutesBeforeEnd: [],
  botSpeakerName: 'Facilitator',
  internalSpeakerNames: [],
  externalSpeakerNames: [],
};

const wire = (repository: OpenAiGptLiveVoiceAssistantSessionRepository) => {
  const spoken: Array<{ text: string; atMs: number }> = [];
  const facilitator = new FacilitationRunUseCase({
    config,
    speak: async (text) => {
      spoken.push({ text, atMs: Date.now() });
    },
    log: () => undefined,
  });
  repository.listenForSpeech((speech) => {
    if (speech.speakerRole !== 'participant') return;
    if (speech.completed)
      facilitator.onSpeechEnded(
        speech.startedAtMs,
        speech.text === '' ? speech.startedAtMs : null,
      );
    else if (speech.text === '') facilitator.onSpeechStarted();
    else facilitator.onParticipantWords(Date.now());
  });
  repository.listenForUtterances(({ utterance }) => {
    facilitator.onUtterance(utterance);
    void facilitator.tick(Date.now());
  });
  return { facilitator, spoken };
};

const setEventTime = (baseMs: number, offsetMs: number): void => {
  jest.setSystemTime(new Date(baseMs + offsetMs));
};

const send = (
  transport: FakeTransport,
  baseMs: number,
  offsetMs: number,
  event: Record<string, unknown>,
): void => {
  setEventTime(baseMs, offsetMs);
  transport.handler?.(event);
};

const tickAt = async (
  facilitator: FacilitationRunUseCase,
  baseMs: number,
  offsetMs: number,
): Promise<void> => {
  setEventTime(baseMs, offsetMs);
  await facilitator.tick(baseMs + offsetMs);
};

const buildMeeting = async () => {
  const transport = new FakeTransport();
  const repository = buildRepository(transport);
  await repository.open({ instructions: 'listen' });
  return { transport, repository, ...wire(repository) };
};

describe('OpenAiGptLiveVoiceAssistantSessionRepository agenda hand-off timing', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date(10_000));
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('requests the next agenda line 0.4 s after the last transcript and not before 0.9 s after the measured voice end', async () => {
    const { transport, facilitator, spoken } = await buildMeeting();
    const baseMs = 10_000;
    send(transport, baseMs, -1189, { type: 'local.input_speech.started' });
    for (const [offsetMs, delta] of [
      [-101, '次'],
      [76, 'の'],
      [346, '議'],
      [463, '題に'],
      [719, '進み'],
    ] as const) {
      send(transport, baseMs, offsetMs, {
        type: 'session.input_transcript.delta',
        delta,
      });
      await tickAt(facilitator, baseMs, offsetMs);
    }
    send(transport, baseMs, 862, { type: 'local.input_speech.stopped' });
    send(transport, baseMs, 1136, {
      type: 'session.input_transcript.delta',
      delta: 'ましょう',
    });
    await jest.advanceTimersByTimeAsync(300);
    await tickAt(facilitator, baseMs, 1436);
    send(transport, baseMs, 1495, {
      type: 'session.input_transcript.delta',
      delta: '。',
    });
    await tickAt(facilitator, baseMs, 1495);
    expect(spoken).toEqual([]);
    await tickAt(facilitator, baseMs, 1895);

    expect(spoken).toEqual([{ text: 'Second hand-off', atMs: baseMs + 1895 }]);
  });

  it('does not hand off while a sentence is paused or continues speaking', async () => {
    const { transport, facilitator, spoken } = await buildMeeting();
    const baseMs = 10_000;
    send(transport, baseMs, 0, { type: 'local.input_speech.started' });
    send(transport, baseMs, 10, {
      type: 'session.input_transcript.delta',
      delta: '次の議題に',
    });
    send(transport, baseMs, 20, { type: 'local.input_speech.stopped' });
    for (let offsetMs = 200; offsetMs <= 1000; offsetMs += 200)
      await tickAt(facilitator, baseMs, offsetMs);
    send(transport, baseMs, 1020, { type: 'local.input_speech.started' });
    send(transport, baseMs, 1030, {
      type: 'session.input_transcript.delta',
      delta: '進む前に一つ質問があります',
    });
    for (let offsetMs = 1200; offsetMs <= 3000; offsetMs += 200)
      await tickAt(facilitator, baseMs, offsetMs);

    expect(spoken).toEqual([]);
  });

  it('does not hand off while the customer resumes before the settle period ends', async () => {
    const { transport, facilitator, spoken } = await buildMeeting();
    const baseMs = 10_000;
    send(transport, baseMs, 0, { type: 'local.input_speech.started' });
    send(transport, baseMs, 10, {
      type: 'session.input_transcript.delta',
      delta: '次の議題に進みましょう',
    });
    send(transport, baseMs, 20, { type: 'local.input_speech.stopped' });
    await tickAt(facilitator, baseMs, 200);
    send(transport, baseMs, 220, { type: 'local.input_speech.started' });
    send(transport, baseMs, 230, {
      type: 'session.input_transcript.delta',
      delta: '質問があります',
    });
    for (let offsetMs = 400; offsetMs <= 2000; offsetMs += 200)
      await tickAt(facilitator, baseMs, offsetMs);

    expect(spoken).toEqual([]);
  });
});
