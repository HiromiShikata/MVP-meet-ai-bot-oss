import { FacilitatorConfig } from '../../domain/entities/FacilitatorConfig';
import { VoiceSpeech } from '../../domain/entities/VoiceSpeech';
import {
  FACILITATION_TICK_MS,
  FacilitationRunUseCase,
} from '../../domain/usecases/FacilitationRunUseCase';
import { GptLiveAudioTransport } from './GptLiveAudioTransport';
import { OpenAiGptLiveVoiceAssistantSessionRepository } from './OpenAiGptLiveVoiceAssistantSessionRepository';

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

const sentFacilitationLines = (
  recorded: Record<string, unknown>[],
): Record<string, unknown>[] =>
  recorded.filter((event) => event.type === 'local.facilitation_speech.sent');

const BASE_MS = 10_000;
const VOICE_STOP_AT_MS = BASE_MS + 1120;
const CUSTOMER_TRANSCRIPT_AT_MS = BASE_MS + 1510;

const config: FacilitatorConfig = {
  facilitatorName: 'Facilitator',
  companyName: 'Example Co.',
  meetingStartAtMs: 0,
  meetingEndAtMs: 30 * 60000,
  greetingText: 'greeting',
  closingText: 'closing',
  agenda: [
    { title: 'a', handOffText: 'handoff-a' },
    { title: 'b', handOffText: 'handoff-b' },
  ],
  timeAnnouncementMinutesBeforeEnd: [],
  botSpeakerName: 'Facilitator',
  internalSpeakerNames: ['Example Host'],
  externalSpeakerNames: ['Guest Taro'],
};

const buildHarness = async (meetingEndAtMs: number) => {
  jest.setSystemTime(new Date(BASE_MS));
  const recorded: Record<string, unknown>[] = [];
  const transport = new FakeTransport();
  const repository = new OpenAiGptLiveVoiceAssistantSessionRepository({
    fetch: async () => response({ transport: { sdp: 'answer-sdp' } }),
    readApiKey: () => 'test-key',
    transport,
    logError: jest.fn(),
    recordEvent: (event) => recorded.push(event),
  });
  await repository.open({ instructions: 'listen' });
  const useCase = new FacilitationRunUseCase({
    config: { ...config, meetingEndAtMs },
    speak: (text, delivery) => repository.speak(text, delivery),
    log: () => undefined,
  });
  repository.listenForSpeechActivity(() =>
    useCase.onSpeechActivity(Date.now()),
  );
  repository.listenForUtterances(({ utterance }) => {
    useCase.onUtterance(utterance);
    void useCase.tick(Date.now());
  });
  repository.listenForSpeech?.((speech: VoiceSpeech) => {
    if (speech.speakerRole === 'participant') {
      if (speech.completed)
        useCase.onSpeechEnded(
          speech.startedAtMs,
          speech.text === '' ? speech.startedAtMs : null,
        );
      else if (speech.text === '') useCase.onSpeechStarted(speech.startedAtMs);
      else useCase.onParticipantWords(Date.now());
    } else if (speech.text === '') {
      if (speech.completed) useCase.onBotVoiceEnded(Date.now());
      else useCase.onBotVoiceStarted();
    } else if (speech.instructed !== true) {
      useCase.onSelfSpokenText({
        speechId: speech.speechId,
        startedAtMs: speech.startedAtMs,
        text: speech.text,
      });
    }
  });
  const ticker = setInterval(
    () => void useCase.tick(Date.now()),
    FACILITATION_TICK_MS,
  );
  const advanceTo = async (atMs: number): Promise<void> => {
    await jest.advanceTimersByTimeAsync(atMs - Date.now());
  };
  return { transport, recorded, useCase, ticker, advanceTo };
};

describe('facilitation timing with the session repository and the use case', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('sends the agenda hand-off request within one tick of the transcript that completes it', async () => {
    const harness = await buildHarness(30 * 60000);
    const { transport, recorded, advanceTo, ticker } = harness;
    try {
      transport.handler?.({ type: 'local.input_speech.started' });
      await advanceTo(VOICE_STOP_AT_MS);
      transport.handler?.({ type: 'local.input_speech.stopped' });
      await advanceTo(CUSTOMER_TRANSCRIPT_AT_MS);
      transport.handler?.({
        type: 'session.input_transcript.delta',
        delta: '次の議題へ',
      });
      await advanceTo(VOICE_STOP_AT_MS + 1000);

      const sent = sentFacilitationLines(recorded);
      expect(sent).toHaveLength(1);
      const sentAtMs = sent[0].sentAtMs as number;
      expect(sentAtMs - CUSTOMER_TRANSCRIPT_AT_MS).toBeGreaterThanOrEqual(0);
      expect(sentAtMs - CUSTOMER_TRANSCRIPT_AT_MS).toBeLessThanOrEqual(
        FACILITATION_TICK_MS,
      );
    } finally {
      clearInterval(ticker);
    }
  });

  it.each([
    {
      answer: 'ありがとうございました。',
      gapMs: 400,
      case: 'the answer ends a sentence',
    },
    {
      answer: '次の議題に進みますので',
      gapMs: 1000,
      case: 'the answer stops mid-sentence',
    },
  ])(
    'sends the closing $gapMs ms after the bot voice ends when $case',
    async ({ answer, gapMs }) => {
      const harness = await buildHarness(15_000);
      const { transport, recorded, advanceTo, ticker } = harness;
      try {
        transport.handler?.({ type: 'local.output_speech.started' });
        await advanceTo(14_000);
        transport.handler?.({
          type: 'session.output_transcript.delta',
          delta: answer,
        });
        await advanceTo(15_500);
        transport.handler?.({ type: 'local.output_speech.stopped' });
        const botVoiceEndAtMs = 15_500;
        await advanceTo(botVoiceEndAtMs + gapMs + 1000);

        const closing = sentFacilitationLines(recorded).filter(
          (event) => event.delivery === 'facilitation-closing',
        );
        expect(closing).toHaveLength(1);
        expect(closing[0].sentAtMs).toBe(botVoiceEndAtMs + gapMs);
      } finally {
        clearInterval(ticker);
      }
    },
  );
});
