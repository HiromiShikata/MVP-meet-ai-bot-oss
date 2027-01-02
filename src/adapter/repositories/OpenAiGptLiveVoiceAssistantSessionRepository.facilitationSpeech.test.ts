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

const buildRepository = (
  transport: FakeTransport,
  recordEvent: (event: Record<string, unknown>) => void = () => undefined,
) =>
  new OpenAiGptLiveVoiceAssistantSessionRepository({
    fetch: async () => response({ transport: { sdp: 'answer-sdp' } }),
    readApiKey: () => 'test-key',
    transport,
    logError: jest.fn(),
    recordEvent,
  });

const instructionSends = (transport: FakeTransport) =>
  transport.events.filter(
    (event) => event.type === 'session.instructions.append',
  );

const acknowledgeLastInstruction = (transport: FakeTransport): void => {
  const sent = instructionSends(transport);
  const last = sent[sent.length - 1];
  transport.handler?.({
    type: 'session.instructions.appended',
    client_event_id: last.event_id,
  });
};

const buildOpenRepository = async (
  recordEvent?: (event: Record<string, unknown>) => void,
) => {
  const transport = new FakeTransport();
  const repository = buildRepository(transport, recordEvent);
  await repository.open({ instructions: 'listen' });
  return { transport, repository };
};

describe('OpenAiGptLiveVoiceAssistantSessionRepository facilitation speech', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date(10_000));
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('records the time each facilitation line is sent to the session', async () => {
    const recorded: Record<string, unknown>[] = [];
    const { transport, repository } = await buildOpenRepository((event) =>
      recorded.push(event),
    );

    void repository.speak('Next item, please.', 'facilitation-line');
    await jest.advanceTimersByTimeAsync(0);

    expect(recorded).toContainEqual({
      type: 'local.facilitation_speech.sent',
      delivery: 'facilitation-line',
      text: 'Next item, please.',
      sentAtMs: 10_000,
    });
    expect(instructionSends(transport)).toHaveLength(1);
  });

  it('sends a facilitation line without waiting for the transcript settle period again', async () => {
    const { transport, repository } = await buildOpenRepository();
    transport.handler?.({ type: 'local.input_speech.started' });
    await jest.advanceTimersByTimeAsync(100);
    transport.handler?.({ type: 'local.input_speech.stopped' });
    await jest.advanceTimersByTimeAsync(50);
    transport.handler?.({
      type: 'session.input_transcript.delta',
      delta: 'はい',
    });
    await jest.advanceTimersByTimeAsync(1450);

    void repository.speak('Next item, please.', 'facilitation-line');
    await jest.advanceTimersByTimeAsync(0);

    expect(instructionSends(transport)).toHaveLength(1);
  });

  it('holds a facilitation line only while the customer is speaking and sends it at the next poll after the customer stops', async () => {
    const { transport, repository } = await buildOpenRepository();
    transport.handler?.({ type: 'local.input_speech.started' });
    void repository.speak('Next item, please.', 'facilitation-line');
    await jest.advanceTimersByTimeAsync(0);
    expect(instructionSends(transport)).toHaveLength(0);

    await jest.advanceTimersByTimeAsync(2000);
    expect(instructionSends(transport)).toHaveLength(0);

    transport.handler?.({ type: 'local.input_speech.stopped' });
    await jest.advanceTimersByTimeAsync(49);
    expect(instructionSends(transport)).toHaveLength(0);
    await jest.advanceTimersByTimeAsync(1);
    expect(instructionSends(transport)).toHaveLength(1);
  });

  it('resumes a closing from the first unfinished sentence after the customer cuts it off', async () => {
    const { transport, repository } = await buildOpenRepository();
    let closingResolved = false;
    const closing = '本日はありがとうございました。これで終了いたします。';
    void repository.speak(closing, 'facilitation-closing').then(() => {
      closingResolved = true;
    });
    await jest.advanceTimersByTimeAsync(0);
    acknowledgeLastInstruction(transport);
    transport.handler?.({ type: 'local.output_speech.started' });
    await jest.advanceTimersByTimeAsync(300);
    transport.handler?.({
      type: 'session.output_transcript.delta',
      delta: '本日はありがとうございました。これで終了いた',
    });

    transport.handler?.({ type: 'local.input_speech.started' });
    transport.handler?.({ type: 'local.output_speech.stopped' });
    transport.handler?.({ type: 'local.input_speech.stopped' });
    await jest.advanceTimersByTimeAsync(1500);
    await jest.advanceTimersByTimeAsync(2000);

    const sent = instructionSends(transport);
    expect(sent).toHaveLength(2);
    expect(sent[1].content).toContain(
      'Read the following exactly, without an introduction or explanation: <say>これで終了いたします。</say>',
    );
    expect(sent[1].content).not.toContain('本日はありがとうございました。');
    expect(closingResolved).toBe(false);

    acknowledgeLastInstruction(transport);
    transport.handler?.({ type: 'local.output_speech.started' });
    transport.handler?.({ type: 'local.output_speech.stopped' });
    await jest.advanceTimersByTimeAsync(1500);
    await jest.advanceTimersByTimeAsync(0);

    expect(closingResolved).toBe(true);
    expect(instructionSends(transport)).toHaveLength(2);
  });

  it('waits at least two seconds after customer silence before resuming the closing', async () => {
    const { transport, repository } = await buildOpenRepository();
    void repository.speak('Closing text.', 'facilitation-closing');
    await jest.advanceTimersByTimeAsync(0);
    acknowledgeLastInstruction(transport);
    transport.handler?.({ type: 'local.output_speech.started' });
    transport.handler?.({ type: 'local.input_speech.started' });
    transport.handler?.({ type: 'local.output_speech.stopped' });
    transport.handler?.({ type: 'local.input_speech.stopped' });
    await jest.advanceTimersByTimeAsync(500);
    transport.handler?.({ type: 'local.output_speech.started' });

    await jest.advanceTimersByTimeAsync(1499);
    expect(instructionSends(transport)).toHaveLength(1);
    await jest.advanceTimersByTimeAsync(1);
    expect(instructionSends(transport)).toHaveLength(1);
    transport.handler?.({ type: 'local.output_speech.stopped' });
    await jest.advanceTimersByTimeAsync(0);
    expect(instructionSends(transport)).toHaveLength(2);
  });

  it('answers a customer question before continuing an interrupted closing', async () => {
    const { transport, repository } = await buildOpenRepository();
    const speeches: Record<string, unknown>[] = [];
    repository.listenForSpeech((speech) => speeches.push(speech));
    void repository.speak('Closing text.', 'facilitation-closing');
    await jest.advanceTimersByTimeAsync(0);
    acknowledgeLastInstruction(transport);
    transport.handler?.({ type: 'local.output_speech.started' });
    transport.handler?.({
      type: 'session.output_transcript.delta',
      delta: 'Closing',
    });
    transport.handler?.({ type: 'local.input_speech.started' });
    transport.handler?.({ type: 'local.output_speech.stopped' });
    transport.handler?.({
      type: 'session.input_transcript.delta',
      delta: '質問があります。',
    });
    transport.handler?.({ type: 'local.input_speech.stopped' });
    await jest.advanceTimersByTimeAsync(500);
    transport.handler?.({ type: 'local.output_speech.started' });
    await jest.advanceTimersByTimeAsync(2000);

    expect(instructionSends(transport)).toHaveLength(1);
    transport.handler?.({
      type: 'session.output_transcript.delta',
      delta: 'ご質問への回答です。',
    });
    transport.handler?.({ type: 'local.output_speech.stopped' });
    await jest.advanceTimersByTimeAsync(1500);
    await jest.advanceTimersByTimeAsync(500);
    expect(
      speeches.some(
        (speech) =>
          speech.text === 'ご質問への回答です。' && speech.completed === true,
      ),
    ).toBe(true);
    expect(instructionSends(transport)).toHaveLength(2);
    expect(instructionSends(transport)[1].content).toContain(
      '<say>Closing text.</say>',
    );
  });

  it('reports the interrupted and resumed closing as separate timed speech utterances', async () => {
    const { transport, repository } = await buildOpenRepository();
    const speeches: Record<string, unknown>[] = [];
    repository.listenForSpeech((speech) => speeches.push(speech));
    const closing = '本日はありがとうございました。これで終了いたします。';
    void repository.speak(closing, 'facilitation-closing');
    await jest.advanceTimersByTimeAsync(0);
    acknowledgeLastInstruction(transport);
    transport.handler?.({ type: 'local.output_speech.started' });
    jest.setSystemTime(new Date(10_300));
    transport.handler?.({
      type: 'session.output_transcript.delta',
      delta: '本日はありがとうございました。これで終了いた',
    });
    transport.handler?.({ type: 'local.input_speech.started' });
    transport.handler?.({ type: 'local.output_speech.stopped' });
    jest.setSystemTime(new Date(10_400));
    transport.handler?.({ type: 'local.input_speech.stopped' });
    await jest.advanceTimersByTimeAsync(1500);
    await jest.advanceTimersByTimeAsync(2000);
    acknowledgeLastInstruction(transport);
    jest.setSystemTime(new Date(12_500));
    transport.handler?.({ type: 'local.output_speech.started' });
    transport.handler?.({
      type: 'session.output_transcript.delta',
      delta: 'これで終了いたします。',
    });
    transport.handler?.({ type: 'local.output_speech.stopped' });
    await jest.advanceTimersByTimeAsync(1500);

    const completed = speeches.filter(
      (speech) =>
        speech.speakerRole === 'bot' &&
        speech.completed === true &&
        speech.text !== '',
    );
    expect(completed.map((speech) => speech.text)).toEqual([
      '本日はありがとうございました。これで終了いた',
      'これで終了いたします。',
    ]);
    expect(completed.map((speech) => speech.startedAtMs)).toEqual([
      10_000, 12_500,
    ]);
  });

  it('repeats a closing that includes the recording end sentence from its first word when it is cut off', async () => {
    const { transport, repository } = await buildOpenRepository();
    const closing =
      'Closing text. The recording ends when everyone leaves the meeting.';
    void repository.speak(closing, 'facilitation-closing');
    await jest.advanceTimersByTimeAsync(0);
    acknowledgeLastInstruction(transport);
    transport.handler?.({ type: 'local.output_speech.started' });
    await jest.advanceTimersByTimeAsync(300);

    transport.handler?.({ type: 'local.input_speech.started' });
    transport.handler?.({ type: 'local.output_speech.stopped' });
    transport.handler?.({ type: 'local.input_speech.stopped' });
    await jest.advanceTimersByTimeAsync(1500);
    await jest.advanceTimersByTimeAsync(2000);

    const sent = instructionSends(transport);
    expect(sent).toHaveLength(2);
    expect(sent[1].content).toBe(sent[0].content);
    expect(sent[1].content).toContain(closing);
  });
});
