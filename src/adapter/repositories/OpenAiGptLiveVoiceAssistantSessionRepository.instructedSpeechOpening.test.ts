import { OpenAiGptLiveVoiceAssistantSessionRepository } from './OpenAiGptLiveVoiceAssistantSessionRepository';
import { GptLiveAudioTransport } from './GptLiveAudioTransport';

class FakeTransport implements GptLiveAudioTransport {
  handler: ((event: Record<string, unknown>) => void) | null = null;
  events: Record<string, unknown>[] = [];
  mutedStates: boolean[] = [];
  closeCount = 0;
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
    if (event.type === 'session.close')
      this.handler?.({ type: 'session.closed' });
  };
  onEvent = (handler: (event: Record<string, unknown>) => void): void => {
    this.handler = handler;
  };
  close = async (): Promise<void> => {
    this.closeCount += 1;
  };
}

const response = (body: unknown): Response =>
  ({ ok: true, status: 200, json: async () => body }) as Response;

const buildRepository = (transport: FakeTransport, recordEvent = jest.fn()) =>
  new OpenAiGptLiveVoiceAssistantSessionRepository({
    fetch: async () => response({ transport: { sdp: 'answer-sdp' } }),
    readApiKey: () => 'test-key',
    transport,
    logError: jest.fn(),
    recordEvent,
  });

const lastInstruction = (transport: FakeTransport): Record<string, unknown> => {
  const event = [...transport.events]
    .reverse()
    .find((candidate) => candidate.type === 'session.instructions.append');
  if (event === undefined) throw new Error('speech append was not sent');
  return event;
};

const acceptInstruction = (transport: FakeTransport): void => {
  const event = lastInstruction(transport);
  transport.handler?.({
    type: 'session.instructions.appended',
    client_event_id: event.event_id,
  });
};

const instructionCount = (transport: FakeTransport): number =>
  transport.events.filter(
    (event) => event.type === 'session.instructions.append',
  ).length;

describe('instructed speech opening', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('opens from the first sound when the accepted instruction starts after the old voice stops', async () => {
    const transport = new FakeTransport();
    const repository = buildRepository(transport);
    await repository.open({ instructions: 'listen' });
    repository.beginExclusiveSpeech();
    transport.handler?.({ type: 'local.output_speech.started' });
    const speaking = repository.speak('録画と文字起こしを開始します。');
    acceptInstruction(transport);
    transport.handler?.({ type: 'local.output_speech.stopped' });
    transport.handler?.({ type: 'local.output_speech.started' });
    expect(transport.mutedStates).toEqual([true, false]);
    transport.handler?.({
      type: 'session.output_transcript.delta',
      delta: '録画と文字起こしを開始します。',
    });
    transport.handler?.({ type: 'local.output_speech.stopped' });
    await jest.advanceTimersByTimeAsync(1500);
    await speaking;
  });

  it('opens when the accepted instruction continues the voice and its post-acceptance transcript begins', async () => {
    const transport = new FakeTransport();
    const repository = buildRepository(transport);
    await repository.open({ instructions: 'listen' });
    repository.beginExclusiveSpeech();
    transport.handler?.({ type: 'local.output_speech.started' });
    const speaking = repository.speak('録画と文字起こしを開始します。');
    acceptInstruction(transport);
    transport.handler?.({
      type: 'session.output_transcript.delta',
      delta: '録画と文字起こしを開始します。',
    });
    expect(transport.mutedStates).toEqual([true, false]);
    transport.handler?.({ type: 'local.output_speech.stopped' });
    await jest.advanceTimersByTimeAsync(1500);
    await speaking;
  });

  it('opens at the next started after a pre-acceptance transcript', async () => {
    const transport = new FakeTransport();
    const repository = buildRepository(transport);
    await repository.open({ instructions: 'listen' });
    repository.beginExclusiveSpeech();
    transport.handler?.({ type: 'local.output_speech.started' });
    const speaking = repository.speak('録画と文字起こしを開始します。');
    transport.handler?.({
      type: 'session.output_transcript.delta',
      delta: '録画と文字起こしを開始します。',
    });
    acceptInstruction(transport);
    expect(transport.mutedStates).toEqual([true]);
    transport.handler?.({ type: 'local.output_speech.stopped' });
    transport.handler?.({ type: 'local.output_speech.started' });
    expect(transport.mutedStates).toEqual([true, false]);
    transport.handler?.({
      type: 'session.output_transcript.delta',
      delta: '録画と文字起こしを開始します。',
    });
    transport.handler?.({ type: 'local.output_speech.stopped' });
    await jest.advanceTimersByTimeAsync(1500);
    await speaking;
  });

  it('does not complete when only the old voice stops and starts again', async () => {
    const transport = new FakeTransport();
    const repository = buildRepository(transport);
    await repository.open({ instructions: 'listen' });
    repository.beginExclusiveSpeech();
    transport.handler?.({ type: 'local.output_speech.started' });
    let resolved = false;
    void repository.speak('録画と文字起こしを開始します。').then(() => {
      resolved = true;
    });
    acceptInstruction(transport);
    transport.handler?.({ type: 'local.output_speech.stopped' });
    await jest.advanceTimersByTimeAsync(2000);
    expect(resolved).toBe(false);
    transport.handler?.({ type: 'local.output_speech.started' });
    transport.handler?.({
      type: 'session.output_transcript.delta',
      delta: '録画と文字起こしを開始します。',
    });
    transport.handler?.({ type: 'local.output_speech.stopped' });
    await jest.advanceTimersByTimeAsync(1500);
    expect(resolved).toBe(true);
  });

  it('re-instructs once and records both unheard sentence endings', async () => {
    const transport = new FakeTransport();
    const recordEvent = jest.fn();
    const repository = buildRepository(transport, recordEvent);
    await repository.open({ instructions: 'listen' });
    repository.beginExclusiveSpeech();
    transport.handler?.({ type: 'local.output_speech.started' });
    const text = '録画と文字起こしを開始します。';
    const speaking = repository.speak(text);
    transport.handler?.({
      type: 'session.output_transcript.delta',
      delta: text,
    });
    acceptInstruction(transport);
    transport.handler?.({ type: 'local.output_speech.stopped' });
    await jest.advanceTimersByTimeAsync(1500);
    let resolved = false;
    void speaking.then(() => {
      resolved = true;
    });
    expect(resolved).toBe(false);
    expect(instructionCount(transport)).toBe(2);
    expect(recordEvent).toHaveBeenCalledWith({
      type: 'local.instructed_speech.unheard',
      reinstructed: true,
    });
    transport.handler?.({ type: 'local.output_speech.started' });
    transport.handler?.({
      type: 'session.output_transcript.delta',
      delta: text,
    });
    acceptInstruction(transport);
    transport.handler?.({ type: 'local.output_speech.stopped' });
    await jest.advanceTimersByTimeAsync(1500);
    await speaking;
    expect(recordEvent).toHaveBeenCalledWith({
      type: 'local.instructed_speech.unheard',
      reinstructed: false,
    });
    expect(
      recordEvent.mock.calls.filter(
        ([event]) =>
          (event as Record<string, unknown>).type ===
          'local.instructed_speech.unheard',
      ),
    ).toHaveLength(2);
  });

  it('does not re-instruct after a deliberate participant-answer drop', async () => {
    const transport = new FakeTransport();
    const recordEvent = jest.fn();
    const repository = buildRepository(transport, recordEvent);
    await repository.open({ instructions: 'listen' });
    repository.beginExclusiveSpeech();
    transport.handler?.({ type: 'local.output_speech.started' });
    const speaking = repository.speak(
      '録画と文字起こしを開始します。',
      'unless-participant-answers',
    );
    transport.handler?.({
      type: 'session.output_transcript.delta',
      delta: '録画と文字起こしを開始します。',
    });
    acceptInstruction(transport);
    transport.handler?.({ type: 'local.output_speech.stopped' });
    repository.startReAsk();
    transport.handler?.({ type: 'local.input_speech.started' });
    await jest.advanceTimersByTimeAsync(1500);
    await speaking;
    expect(instructionCount(transport)).toBe(1);
    expect(recordEvent).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: 'local.instructed_speech.unheard' }),
    );
  });

  it('does not re-instruct when the session is closed while the sentence is muted', async () => {
    const transport = new FakeTransport();
    const recordEvent = jest.fn();
    const repository = buildRepository(transport, recordEvent);
    await repository.open({ instructions: 'listen' });
    repository.beginExclusiveSpeech();
    transport.handler?.({ type: 'local.output_speech.started' });
    const speaking = repository.speak('録画と文字起こしを開始します。');
    transport.handler?.({
      type: 'session.output_transcript.delta',
      delta: '録画と文字起こしを開始します。',
    });
    acceptInstruction(transport);
    transport.handler?.({ type: 'local.output_speech.stopped' });
    void repository.close();
    await jest.advanceTimersByTimeAsync(2000);
    await speaking;
    expect(instructionCount(transport)).toBe(1);
    expect(recordEvent).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: 'local.instructed_speech.unheard' }),
    );
  });

  it('does not re-instruct when the instructed output opened', async () => {
    const transport = new FakeTransport();
    const recordEvent = jest.fn();
    const repository = buildRepository(transport, recordEvent);
    await repository.open({ instructions: 'listen' });
    repository.beginExclusiveSpeech();
    transport.handler?.({ type: 'local.output_speech.started' });
    const speaking = repository.speak('録画と文字起こしを開始します。');
    acceptInstruction(transport);
    transport.handler?.({
      type: 'session.output_transcript.delta',
      delta: '録画と文字起こしを開始します。',
    });
    transport.handler?.({ type: 'local.output_speech.stopped' });
    await jest.advanceTimersByTimeAsync(1500);
    await speaking;
    expect(instructionCount(transport)).toBe(1);
    expect(recordEvent).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: 'local.instructed_speech.unheard' }),
    );
  });

  it.each([
    ['before acceptance', false],
    ['after acceptance while the old voice sounds', true],
  ])(
    'replays the accepted instruction after the old voice stops at the recorded order (%s)',
    async (_transcriptOrder, transcriptAfterAcceptance) => {
      const transport = new FakeTransport();
      const repository = buildRepository(transport);
      await repository.open({ instructions: 'listen' });
      repository.beginExclusiveSpeech();
      transport.handler?.({ type: 'local.output_speech.started' });
      let resolved = false;
      const speaking = repository
        .speak('ありがとうございます。では開始させていただきます。')
        .then(() => {
          resolved = true;
        });
      if (!transcriptAfterAcceptance) {
        transport.handler?.({
          type: 'session.output_transcript.delta',
          delta: 'ありがとうございます',
        });
      }
      acceptInstruction(transport);
      if (transcriptAfterAcceptance) {
        transport.handler?.({
          type: 'session.output_transcript.delta',
          delta: 'ありがとうございます',
        });
      }
      await jest.advanceTimersByTimeAsync(52);
      transport.handler?.({ type: 'local.output_speech.stopped' });
      await jest.advanceTimersByTimeAsync(2);
      transport.handler?.({ type: 'local.output_speech.started' });
      expect(transport.mutedStates.at(-1)).toBe(false);
      expect(resolved).toBe(false);
      transport.handler?.({
        type: 'session.output_transcript.delta',
        delta: 'ありがとうございます。',
      });
      expect(transport.mutedStates.at(-1)).toBe(false);
      transport.handler?.({
        type: 'session.output_transcript.delta',
        delta: 'では開始させていただきます。',
      });
      transport.handler?.({ type: 'local.output_speech.stopped' });
      await jest.advanceTimersByTimeAsync(1499);
      expect(transport.mutedStates.at(-1)).toBe(false);
      await jest.advanceTimersByTimeAsync(1);
      await speaking;
      expect(transport.mutedStates.at(-1)).toBe(true);
      expect(instructionCount(transport)).toBe(1);
    },
  );

  it('stays open when the sentence begins before the old voice stops', async () => {
    const transport = new FakeTransport();
    const repository = buildRepository(transport);
    await repository.open({ instructions: 'listen' });
    repository.beginExclusiveSpeech();
    transport.handler?.({ type: 'local.output_speech.started' });
    const speaking = repository.speak('録画と文字起こしを開始します。');
    acceptInstruction(transport);
    transport.handler?.({
      type: 'session.output_transcript.delta',
      delta: '録画',
    });
    expect(transport.mutedStates).toEqual([true]);
    transport.handler?.({ type: 'local.output_speech.stopped' });
    transport.handler?.({ type: 'local.output_speech.started' });
    expect(transport.mutedStates).toEqual([true, false]);
    transport.handler?.({
      type: 'session.output_transcript.delta',
      delta: 'と文字起こしを開始します。',
    });
    expect(transport.mutedStates).toEqual([true, false]);
    transport.handler?.({ type: 'local.output_speech.stopped' });
    await jest.advanceTimersByTimeAsync(1500);
    await speaking;
  });

  it('opens only when continuing unrelated transcript completes the first four characters', async () => {
    const transport = new FakeTransport();
    const repository = buildRepository(transport);
    await repository.open({ instructions: 'listen' });
    repository.beginExclusiveSpeech();
    transport.handler?.({ type: 'local.output_speech.started' });
    const speaking = repository.speak('録画と文字起こしを開始します。');
    acceptInstruction(transport);
    transport.handler?.({
      type: 'session.output_transcript.delta',
      delta: 'はい、',
    });
    await jest.advanceTimersByTimeAsync(2000);
    expect(transport.mutedStates).toEqual([true]);
    transport.handler?.({
      type: 'session.output_transcript.delta',
      delta: '録画と',
    });
    expect(transport.mutedStates).toEqual([true]);
    transport.handler?.({
      type: 'session.output_transcript.delta',
      delta: '文',
    });
    expect(transport.mutedStates).toEqual([true, false]);
    transport.handler?.({
      type: 'session.output_transcript.delta',
      delta: '字起こしを開始します。',
    });
    transport.handler?.({ type: 'local.output_speech.stopped' });
    await jest.advanceTimersByTimeAsync(1500);
    await speaking;
  });

  it('mutes unrelated restarted speech and opens when the sentence continues', async () => {
    const transport = new FakeTransport();
    const repository = buildRepository(transport);
    await repository.open({ instructions: 'listen' });
    repository.beginExclusiveSpeech();
    transport.handler?.({ type: 'local.output_speech.started' });
    const speaking = repository.speak('録画と文字起こしを開始します。');
    acceptInstruction(transport);
    transport.handler?.({ type: 'local.output_speech.stopped' });
    transport.handler?.({ type: 'local.output_speech.started' });
    transport.handler?.({
      type: 'session.output_transcript.delta',
      delta: 'はい、少々お待ちください。',
    });
    expect(transport.mutedStates).toEqual([true, false, true]);
    transport.handler?.({
      type: 'session.output_transcript.delta',
      delta: '録画と文字起こしを開始します。',
    });
    expect(transport.mutedStates).toEqual([true, false, true, false]);
    transport.handler?.({ type: 'local.output_speech.stopped' });
    await jest.advanceTimersByTimeAsync(1500);
    await speaking;
  });

  it('re-instructs when restarted speech stays unrelated and stops', async () => {
    const transport = new FakeTransport();
    const recordEvent = jest.fn();
    const repository = buildRepository(transport, recordEvent);
    await repository.open({ instructions: 'listen' });
    repository.beginExclusiveSpeech();
    transport.handler?.({ type: 'local.output_speech.started' });
    const speaking = repository.speak('録画と文字起こしを開始します。');
    acceptInstruction(transport);
    transport.handler?.({ type: 'local.output_speech.stopped' });
    transport.handler?.({ type: 'local.output_speech.started' });
    transport.handler?.({
      type: 'session.output_transcript.delta',
      delta: 'はい、少々お待ちください。',
    });
    transport.handler?.({ type: 'local.output_speech.stopped' });
    await jest.advanceTimersByTimeAsync(1500);
    expect(instructionCount(transport)).toBe(2);
    expect(recordEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'local.instructed_speech.unheard',
        reinstructed: true,
      }),
    );
    void speaking;
  });
});
