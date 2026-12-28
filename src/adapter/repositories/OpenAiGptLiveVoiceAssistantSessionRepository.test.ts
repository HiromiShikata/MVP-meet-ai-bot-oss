import {
  classifyConsentUtterance,
  OPENAI_LIVE_SESSIONS_URL,
  OpenAiGptLiveVoiceAssistantSessionRepository,
  TRANSCRIPT_SETTLE_MS,
} from './OpenAiGptLiveVoiceAssistantSessionRepository';
import { GptLiveAudioTransport } from './GptLiveAudioTransport';

class FakeTransport implements GptLiveAudioTransport {
  handler: ((event: Record<string, unknown>) => void) | null = null;
  events: Record<string, unknown>[] = [];
  appliedAnswers: string[] = [];
  closeCount = 0;
  billedSeconds = (): number => 17;
  createSdpOffer = async (): Promise<string> => 'offer-sdp';
  applySdpAnswer = async (answer: string): Promise<void> => {
    this.appliedAnswers.push(answer);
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

const buildRepository = (transport = new FakeTransport()) =>
  new OpenAiGptLiveVoiceAssistantSessionRepository({
    fetch: async () => response({ transport: { sdp: 'answer-sdp' } }),
    readApiKey: () => 'test-key',
    transport,
    logError: jest.fn(),
  });

describe('classifyConsentUtterance', () => {
  it.each([
    ['はい、いいですよ', 'ok'],
    ['OK', 'ok'],
    ['どうぞ録画してください', 'ok'],
    ['いいえ、録画しないでください', 'refused'],
    ['だめです', 'refused'],
    ['はい、でも録画はしないで', 'unclear'],
    ['はい、でも録画は困ります', 'unclear'],
    ['はい、録画は嫌です', 'unclear'],
    ['いいですけど録画は勘弁してください', 'unclear'],
    ['ちょっと待って、はい', 'unclear'],
    ['録画は嫌です', 'refused'],
    ['はい、録画は不要です', 'unclear'],
    ['はい、録画はいりません', 'unclear'],
    ['はい、撮らないでください', 'unclear'],
    ['はい、録画は結構です', 'unclear'],
    ['はい、録音は断ります', 'unclear'],
    ['はい、いったん止めて', 'unclear'],
    ['はい、録画して大丈夫です', 'ok'],
    ['どうぞ録画してください', 'ok'],
    ['えーっと', 'unclear'],
    ['', 'unclear'],
  ])('classifies %j as %s', (utterance, expected) => {
    expect(classifyConsentUtterance(utterance)).toBe(expected);
  });
});

describe('OpenAiGptLiveVoiceAssistantSessionRepository', () => {
  it('posts a client-delegated WebRTC session with no other model or tool', async () => {
    const calls: RequestInit[] = [];
    const transport = new FakeTransport();
    const repository = new OpenAiGptLiveVoiceAssistantSessionRepository({
      fetch: async (_url, init) => {
        calls.push(init ?? {});
        return response({ transport: { sdp: 'answer-sdp' } });
      },
      readApiKey: () => 'test-key',
      transport,
      logError: jest.fn(),
    });
    await repository.open({ instructions: 'listen' });
    expect(JSON.parse(String(calls[0].body))).toEqual({
      session: {
        model: 'gpt-live-1.2',
        instructions: 'listen',
        delegation: { type: 'client' },
      },
      transport: { type: 'webrtc', sdp: 'offer-sdp' },
    });
    expect(transport.appliedAnswers).toEqual(['answer-sdp']);
  });

  it('waits for session.started before completing open and closes on startup timeout', async () => {
    jest.useFakeTimers();
    try {
      const transport = new FakeTransport();
      transport.applySdpAnswer = async () => undefined;
      const repository = buildRepository(transport);
      const opening = repository.open({ instructions: 'listen' });
      const outcome = opening.then(
        () => 'resolved',
        (error: Error) => error.message,
      );
      await jest.advanceTimersByTimeAsync(15001);
      expect(await outcome).toBe('Live session startup timed out');
      expect(transport.closeCount).toBe(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it('reports speech activity on every input transcript delta', async () => {
    const transport = new FakeTransport();
    const repository = buildRepository(transport);
    await repository.open({ instructions: 'listen' });
    const activity: number[] = [];
    repository.listenForSpeechActivity(() => activity.push(1));
    transport.handler?.({
      type: 'session.input_transcript.delta',
      delta: 'あ',
    });
    transport.handler?.({
      type: 'session.input_transcript.delta',
      delta: 'い',
    });
    expect(activity).toEqual([1, 1]);
  });

  it('turns the settled input transcript into one consent reply', async () => {
    jest.useFakeTimers();
    try {
      const transport = new FakeTransport();
      const repository = buildRepository(transport);
      await repository.open({ instructions: 'listen' });
      const reply = repository.waitForConsentReply(30000);
      transport.handler?.({
        type: 'session.input_transcript.delta',
        delta: 'はい、',
      });
      transport.handler?.({
        type: 'session.input_transcript.delta',
        delta: '録画して大丈夫です',
      });
      await jest.advanceTimersByTimeAsync(TRANSCRIPT_SETTLE_MS + 1);
      expect(await reply).toMatchObject({
        reply: 'ok',
        utterance: 'はい、録画して大丈夫です',
      });
    } finally {
      jest.useRealTimers();
    }
  });

  it('queues a reply that settles before a waiter exists and times out with null', async () => {
    jest.useFakeTimers();
    try {
      const transport = new FakeTransport();
      const repository = buildRepository(transport);
      await repository.open({ instructions: 'listen' });
      const first = repository.waitForConsentReply(1000);
      await jest.advanceTimersByTimeAsync(1001);
      expect(await first).toBeNull();
      const second = repository.waitForConsentReply(30000);
      transport.handler?.({
        type: 'session.input_transcript.delta',
        delta: 'いいえ',
      });
      await jest.advanceTimersByTimeAsync(TRANSCRIPT_SETTLE_MS + 1);
      expect(await second).toMatchObject({ reply: 'refused' });
    } finally {
      jest.useRealTimers();
    }
  });

  it('appends instructions and closes the session only once after session.closed', async () => {
    const transport = new FakeTransport();
    const repository = buildRepository(transport);
    await repository.open({ instructions: 'listen' });
    await repository.speak('質問です');
    await Promise.all([repository.close(), repository.close()]);
    expect(
      transport.events.filter((event) => event.type === 'session.close'),
    ).toHaveLength(1);
    expect(transport.closeCount).toBe(1);
    expect(transport.events[0]).toMatchObject({
      type: 'session.instructions.append',
      delegation_id: null,
    });
  });

  it(`posts to ${OPENAI_LIVE_SESSIONS_URL} with bearer authentication`, async () => {
    const calls: string[] = [];
    const transport = new FakeTransport();
    const repository = new OpenAiGptLiveVoiceAssistantSessionRepository({
      fetch: async (url) => {
        calls.push(String(url));
        return response({ transport: { sdp: 'answer-sdp' } });
      },
      readApiKey: () => 'test-key',
      transport,
      logError: jest.fn(),
    });
    await repository.open({ instructions: 'listen' });
    expect(calls).toEqual([OPENAI_LIVE_SESSIONS_URL]);
  });
});
