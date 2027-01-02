import {
  OpenAiGptLiveVoiceAssistantSessionRepository,
  buildLiveSessionRequestBody,
} from './OpenAiGptLiveVoiceAssistantSessionRepository';
import type { GptLiveAudioTransport } from './GptLiveAudioTransport';
import type { FacilitatorVoiceSetting } from '../../domain/entities/FacilitatorVoice';

class TransportFake implements GptLiveAudioTransport {
  handler: ((event: Record<string, unknown>) => void) | null = null;
  events: Record<string, unknown>[] = [];
  createSdpOffer = async (): Promise<string> => 'offer';
  applySdpAnswer = async (): Promise<void> => {
    this.handler?.({ type: 'session.started' });
  };
  sendEvent = (event: Record<string, unknown>): void => {
    this.events.push(event);
  };
  onEvent = (handler: (event: Record<string, unknown>) => void): void => {
    this.handler = handler;
  };
  setOutputMuted = (): void => undefined;
  billedSeconds = (): number => 0;
  close = async (): Promise<void> => undefined;
}

const response = (): Response =>
  ({
    ok: true,
    status: 200,
    json: async () => ({ transport: { sdp: 'answer' } }),
  }) as Response;

describe('OpenAiGptLiveVoiceAssistantSessionRepository configured voice', () => {
  const voiceCases: [
    string,
    FacilitatorVoiceSetting | undefined,
    string | { id: string },
  ][] = [
    ['no voice is configured', undefined, 'harema'],
    ['a built-in voice name is configured', 'cedar', 'cedar'],
    ['a custom voice id is configured', 'voice_abc123', { id: 'voice_abc123' }],
  ];
  it.each(voiceCases)(
    'sends the output voice when %s',
    (...[, voice, expected]) => {
      expect(
        JSON.parse(
          buildLiveSessionRequestBody({
            sdpOffer: 'offer',
            instructions: 'instructions',
            voice,
          }),
        ),
      ).toMatchObject({ session: { audio: { output: { voice: expected } } } });
    },
  );

  it('uses the configured voice on the initial session and every reconnect', async () => {
    jest.useFakeTimers();
    try {
      const transport = new TransportFake();
      const fetchMock = jest.fn<
        Promise<Response>,
        [RequestInfo | URL, RequestInit?]
      >(async () => response());
      const repository = new OpenAiGptLiveVoiceAssistantSessionRepository({
        fetch: fetchMock as typeof globalThis.fetch,
        readApiKey: () => 'test-key',
        transport,
        logError: jest.fn(),
      });

      await repository.open({ instructions: 'instructions', voice: 'cedar' });
      const speaking = repository.speak('reconnect text');
      await Promise.resolve();
      transport.handler?.({ type: 'local.output_speech.started' });
      transport.handler?.({
        type: 'error',
        error: { code: 'context_injection_incomplete', message: 'closed' },
      });
      transport.handler?.({ type: 'session.closed' });
      await jest.advanceTimersByTimeAsync(10);
      transport.handler?.({ type: 'local.output_speech.stopped' });
      await speaking;

      expect(fetchMock).toHaveBeenCalledTimes(2);
      for (const call of fetchMock.mock.calls) {
        const init = call[1];
        expect(JSON.parse(String(init?.body))).toMatchObject({
          session: { audio: { output: { voice: 'cedar' } } },
        });
      }
    } finally {
      jest.useRealTimers();
    }
  });
});
