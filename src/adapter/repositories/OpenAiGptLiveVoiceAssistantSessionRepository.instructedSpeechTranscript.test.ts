import { OpenAiGptLiveVoiceAssistantSessionRepository } from './OpenAiGptLiveVoiceAssistantSessionRepository';
import { GptLiveAudioTransport } from './GptLiveAudioTransport';

class FakeTransport implements GptLiveAudioTransport {
  handler: ((event: Record<string, unknown>) => void) | null = null;
  events: Record<string, unknown>[] = [];
  mutedStates: boolean[] = [];
  setOutputMuted = (muted: boolean): void => {
    this.mutedStates.push(muted);
  };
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

const acceptInstruction = (transport: FakeTransport): void => {
  const event = [...transport.events]
    .reverse()
    .find((candidate) => candidate.type === 'session.instructions.append');
  if (event === undefined) throw new Error('speech append was not sent');
  transport.handler?.({
    type: 'session.instructions.appended',
    client_event_id: event.event_id,
  });
};

const setEventTime = (offsetMs: number): void => {
  jest.setSystemTime(new Date(10_000 + offsetMs));
};

const send = (
  transport: FakeTransport,
  offsetMs: number,
  event: Record<string, unknown>,
): void => {
  setEventTime(offsetMs);
  transport.handler?.(event);
};

const completedBotSpeeches = (
  speeches: Record<string, unknown>[],
): Record<string, unknown>[] =>
  speeches.filter(
    (speech) =>
      speech.speakerRole === 'bot' &&
      speech.completed === true &&
      speech.text !== '',
  );

const runExclusiveSpeech = async (
  text: string,
  ownText: string,
  instructedDelta: string | string[],
): Promise<{
  transport: FakeTransport;
  speeches: Record<string, unknown>[];
  speaking: Promise<void>;
}> => {
  const transport = new FakeTransport();
  const repository = buildRepository(transport);
  await repository.open({ instructions: 'listen' });
  const speeches: Record<string, unknown>[] = [];
  repository.listenForSpeech((speech) => speeches.push(speech));
  repository.beginExclusiveSpeech();
  send(transport, 0, { type: 'local.output_speech.started' });
  const speaking = repository.speak(text);
  send(transport, 500, {
    type: 'session.output_transcript.delta',
    delta: ownText,
  });
  setEventTime(1930);
  acceptInstruction(transport);
  for (const [index, delta] of [instructedDelta].flat().entries())
    send(transport, 2530 + index * 100, {
      type: 'session.output_transcript.delta',
      delta,
    });
  send(transport, 2590, { type: 'local.output_speech.stopped' });
  send(transport, 2860, { type: 'local.output_speech.started' });
  send(transport, 7060, { type: 'local.output_speech.stopped' });
  await jest.advanceTimersByTimeAsync(1500);
  return { transport, speeches, speaking };
};

describe('instructed speech transcript', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    setEventTime(0);
  });

  afterEach(() => jest.useRealTimers());

  it('drops the muted sentence and keeps the instructed sentence at audible start', async () => {
    const instructed = 'では文字起こしはよろしいでしょうか？';
    const { speeches, speaking } = await runExclusiveSpeech(
      instructed,
      '録画は行いません。',
      instructed,
    );
    await speaking;
    expect(completedBotSpeeches(speeches)).toEqual([
      expect.objectContaining({ text: instructed, startedAtMs: 12_860 }),
    ]);
  });

  it('keeps two instructed sentences as one utterance and drops the muted text', async () => {
    const instructed =
      'ありがとうございます。では文字起こしだけ開始させていただきます。';
    const { speeches, speaking } = await runExclusiveSpeech(
      instructed,
      '承知しました。文字起こしを行います。',
      ['ありがとうございます。', 'では文字起こしだけ開始させていただきます。'],
    );
    await speaking;
    expect(completedBotSpeeches(speeches)).toEqual([
      expect.objectContaining({ text: instructed }),
    ]);
  });

  it('keeps only the instructed sentence when the muted sentence has the same opening', async () => {
    const instructed = '文字起こしだけ開始させていただきます。';
    const { speeches, speaking } = await runExclusiveSpeech(
      instructed,
      '文字起こしは行いません。',
      instructed,
    );
    await speaking;
    expect(completedBotSpeeches(speeches)).toEqual([
      expect.objectContaining({ text: instructed }),
    ]);
  });

  it('sends only instructed text to the live caption and speech listener', async () => {
    const instructed = 'では文字起こしはよろしいでしょうか？';
    const { speeches, speaking } = await runExclusiveSpeech(
      instructed,
      '録画は行いません。',
      instructed,
    );
    await speaking;
    const spoken = speeches.filter(
      (speech) =>
        speech.speakerRole === 'bot' &&
        speech.text !== '' &&
        speech.instructed !== true,
    );
    expect(spoken.map(({ text, completed }) => ({ text, completed }))).toEqual([
      { text: instructed, completed: false },
      { text: instructed, completed: true },
    ]);
    expect(new Set(spoken.map((speech) => speech.speechId)).size).toBe(1);
  });

  it('keeps an instructed sentence spoken alone when deltas arrive before unmute', async () => {
    const transport = new FakeTransport();
    const repository = buildRepository(transport);
    await repository.open({ instructions: 'listen' });
    const speeches: Record<string, unknown>[] = [];
    repository.listenForSpeech((speech) => speeches.push(speech));
    repository.beginExclusiveSpeech();
    send(transport, 0, { type: 'local.output_speech.started' });
    const instructed = '録画と文字起こしを開始します。';
    const speaking = repository.speak(instructed);
    acceptInstruction(transport);
    send(transport, 100, {
      type: 'session.output_transcript.delta',
      delta: instructed,
    });
    send(transport, 200, { type: 'local.output_speech.stopped' });
    send(transport, 300, { type: 'local.output_speech.started' });
    send(transport, 400, { type: 'local.output_speech.stopped' });
    await jest.advanceTimersByTimeAsync(1500);
    await speaking;
    expect(completedBotSpeeches(speeches)).toEqual([
      expect.objectContaining({ text: instructed }),
    ]);
  });

  it('keeps one utterance when the transcript pauses inside the instructed sentence', async () => {
    const transport = new FakeTransport();
    const repository = buildRepository(transport);
    await repository.open({ instructions: 'listen' });
    const speeches: Record<string, unknown>[] = [];
    repository.listenForSpeech((speech) => speeches.push(speech));
    repository.beginExclusiveSpeech();
    const speaking = repository.speak('ありがとうございます。では開始します。');
    acceptInstruction(transport);
    transport.handler?.({ type: 'local.output_speech.started' });
    transport.handler?.({
      type: 'session.output_transcript.delta',
      delta: 'ありがとうございます。',
    });
    await jest.advanceTimersByTimeAsync(2000);
    transport.handler?.({
      type: 'session.output_transcript.delta',
      delta: 'では開始します。',
    });
    await jest.advanceTimersByTimeAsync(1000);
    transport.handler?.({ type: 'local.output_speech.stopped' });
    await jest.advanceTimersByTimeAsync(1500);
    await speaking;
    expect(completedBotSpeeches(speeches)).toEqual([
      expect.objectContaining({
        text: 'ありがとうございます。では開始します。',
        startedAtMs: 10_000,
      }),
    ]);
  });

  it('carries no text from exclusive speech into the ordinary conversation', async () => {
    const instructed = 'では文字起こしはよろしいでしょうか？';
    const transport = new FakeTransport();
    const repository = buildRepository(transport);
    await repository.open({ instructions: 'listen' });
    const speeches: Record<string, unknown>[] = [];
    repository.listenForSpeech((speech) => speeches.push(speech));
    repository.beginExclusiveSpeech();
    const speaking = repository.speak(instructed);
    acceptInstruction(transport);
    transport.handler?.({ type: 'local.output_speech.started' });
    transport.handler?.({
      type: 'session.output_transcript.delta',
      delta: instructed,
    });
    await jest.advanceTimersByTimeAsync(1000);
    transport.handler?.({ type: 'local.output_speech.stopped' });
    await jest.advanceTimersByTimeAsync(1500);
    await speaking;
    transport.handler?.({
      type: 'session.output_transcript.delta',
      delta: '録画は行いません。',
    });
    repository.endExclusiveSpeech();
    transport.handler?.({ type: 'local.output_speech.started' });
    transport.handler?.({
      type: 'session.output_transcript.delta',
      delta: '次の議題に進みましょう。',
    });
    await jest.advanceTimersByTimeAsync(1500);
    expect(completedBotSpeeches(speeches).map((speech) => speech.text)).toEqual(
      [instructed, '次の議題に進みましょう。'],
    );
  });

  it('reports ordinary conversation after exclusive speech unchanged', async () => {
    const transport = new FakeTransport();
    const repository = buildRepository(transport);
    await repository.open({ instructions: 'listen' });
    const speeches: Record<string, unknown>[] = [];
    repository.listenForSpeech((speech) => speeches.push(speech));
    repository.beginExclusiveSpeech();
    repository.endExclusiveSpeech();
    send(transport, 100, { type: 'local.output_speech.started' });
    send(transport, 200, {
      type: 'session.output_transcript.delta',
      delta: '次の議題に進みましょう。',
    });
    send(transport, 300, { type: 'local.output_speech.stopped' });
    await jest.advanceTimersByTimeAsync(1500);
    expect(completedBotSpeeches(speeches)).toEqual([
      expect.objectContaining({ text: '次の議題に進みましょう。' }),
    ]);
  });
});
