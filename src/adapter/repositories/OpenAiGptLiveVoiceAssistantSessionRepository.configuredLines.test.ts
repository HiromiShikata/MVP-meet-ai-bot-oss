import {
  OpenAiGptLiveVoiceAssistantSessionRepository,
  buildLiveSessionRequestBody,
} from './OpenAiGptLiveVoiceAssistantSessionRepository';
import type { GptLiveAudioTransport } from './GptLiveAudioTransport';
import type { FacilitatorVoice } from '../../domain/entities/FacilitatorVoice';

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

const acceptLastSpeech = (transport: TransportFake): void => {
  const event = [...transport.events]
    .reverse()
    .find((candidate) => candidate.type === 'session.instructions.append');
  if (event === undefined) throw new Error('speech append was not sent');
  transport.handler?.({
    type: 'session.instructions.appended',
    client_event_id: event.event_id,
  });
};

const response = (): Response =>
  ({
    ok: true,
    status: 200,
    json: async () => ({ transport: { sdp: 'answer' } }),
  }) as Response;

describe('OpenAiGptLiveVoiceAssistantSessionRepository configured voice', () => {
  const voiceCases: [string, FacilitatorVoice | undefined, string][] = [
    ['no voice is configured', undefined, 'harema'],
    ['a built-in voice name is configured', 'cedar', 'cedar'],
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
      acceptLastSpeech(transport);
      transport.handler?.({ type: 'local.output_speech.started' });
      transport.handler?.({
        type: 'error',
        error: { code: 'context_injection_incomplete', message: 'closed' },
      });
      transport.handler?.({ type: 'session.closed' });
      await jest.advanceTimersByTimeAsync(10);
      transport.handler?.({ type: 'local.output_speech.stopped' });
      await jest.advanceTimersByTimeAsync(1500);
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
