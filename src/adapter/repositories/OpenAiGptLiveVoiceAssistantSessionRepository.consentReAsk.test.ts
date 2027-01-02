import { OpenAiGptLiveVoiceAssistantSessionRepository } from './OpenAiGptLiveVoiceAssistantSessionRepository';
import { GptLiveAudioTransport } from './GptLiveAudioTransport';
import {
  RECORDING_CONSENT_QUESTION,
  TRANSCRIPTION_CONSENT_QUESTION,
  VoiceConsentSessionRunUseCase,
} from '../../domain/usecases/VoiceConsentSessionRunUseCase';

const APOLOGY = 'すみません、もう一度お伺いしてもよろしいでしょうか？';

class FakeTransport implements GptLiveAudioTransport {
  handler: ((event: Record<string, unknown>) => void) | null = null;
  instructions: string[] = [];
  events: Record<string, unknown>[] = [];
  setOutputMuted = (): void => undefined;
  billedSeconds = (): number => 0;
  createSdpOffer = async (): Promise<string> => 'offer-sdp';
  applySdpAnswer = async (): Promise<void> => {
    this.handler?.({ type: 'session.started' });
  };
  sendEvent = (event: Record<string, unknown>): void => {
    this.events.push(event);
    if (typeof event.content === 'string')
      this.instructions.push(event.content);
    if (event.type === 'session.close')
      this.handler?.({ type: 'session.closed' });
  };
  onEvent = (handler: (event: Record<string, unknown>) => void): void => {
    this.handler = handler;
  };
  close = async (): Promise<void> => undefined;
  timesInstructed = (text: string): number =>
    this.instructions.filter((content) =>
      content.includes(`<say>${text}</say>`),
    ).length;
  emit = (type: string, delta?: string): void => {
    this.handler?.({ type, delta });
  };
}

const startConsent = async () => {
  const transport = new FakeTransport();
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
  });
  let stopped = false;
  const useCase = new VoiceConsentSessionRunUseCase({
    session,
    consentRecordRepository: { append: async () => undefined },
    costLimitUsd: 10,
    now: () => Date.now(),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    isStopped: () => stopped,
    log: () => undefined,
    facilitator: {
      facilitatorName: 'Facilitator',
      companyName: 'テスト株式会社',
      meetingStartAtMs: Date.now(),
      meetingEndAtMs: Date.now() + 3600000,
      greetingText: '',
      closingText: 'ありがとうございました。',
      agenda: [],
      timeAnnouncementMinutesBeforeEnd: [10, 5],
      botSpeakerName: 'Facilitator',
      internalSpeakerNames: ['Example Host'],
      externalSpeakerNames: ['Guest Taro'],
    },
    participantDirectory: {
      listOtherParticipantNames: async () => ['Guest Taro'],
      listActiveSpeakerNames: async () => [],
    },
  });
  useCase.noteCaption({
    timestamp: 't',
    speaker: 'Guest Taro',
    text: 'はい、文字起こしは大丈夫です。',
  });
  const consent = useCase.requestRecordingConsent();
  await jest.advanceTimersByTimeAsync(10);
  return {
    transport,
    consent,
    useCase,
    stop: async () => {
      stopped = true;
      await jest.advanceTimersByTimeAsync(60000);
      await consent;
    },
  };
};

const botSpeaks = async (transport: FakeTransport): Promise<void> => {
  const event = [...transport.events]
    .reverse()
    .find((candidate) => candidate.type === 'session.instructions.append');
  if (event === undefined) throw new Error('speech append was not sent');
  transport.handler?.({
    type: 'session.instructions.appended',
    client_event_id: event.event_id,
  });
  transport.emit('local.output_speech.started');
  await jest.advanceTimersByTimeAsync(100);
  transport.emit('local.output_speech.stopped');
  await jest.advanceTimersByTimeAsync(1500);
};

const answerUnclearly = async (transport: FakeTransport): Promise<void> => {
  transport.emit('local.input_speech.started');
  transport.emit('session.input_transcript.delta', 'えっと');
  transport.emit('local.input_speech.stopped');
  await jest.advanceTimersByTimeAsync(5000);
};

describe('consent re-ask with the live session', () => {
  jest.setTimeout(60000);
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('does not repeat the question after the participant answered during the apology', async () => {
    const { transport, consent, useCase, stop } = await startConsent();
    await botSpeaks(transport);
    transport.emit('local.input_speech.started');
    transport.emit('session.input_transcript.delta', 'いいえ、録画は結構です');
    transport.emit('local.input_speech.stopped');
    await jest.advanceTimersByTimeAsync(5000);
    await botSpeaks(transport);
    await answerUnclearly(transport);
    expect(transport.timesInstructed(APOLOGY)).toBe(1);

    transport.emit('local.input_speech.started');
    transport.emit('local.output_speech.started');
    transport.emit(
      'session.input_transcript.delta',
      'はい、文字起こしは大丈夫です。',
    );
    useCase.noteCaption({
      timestamp: 't',
      speaker: 'Guest Taro',
      text: 'はい、文字起こしは大丈夫です。',
    });
    await jest.advanceTimersByTimeAsync(1500);
    transport.emit('local.input_speech.stopped');
    transport.emit('local.output_speech.stopped');
    await jest.advanceTimersByTimeAsync(5000);

    expect(transport.timesInstructed(TRANSCRIPTION_CONSENT_QUESTION)).toBe(1);
    await botSpeaks(transport);
    await expect(consent).resolves.toBe('transcription-only');
    await stop();
  });

  it('asks again only after the normal wait when the words spoken during the apology are unclear', async () => {
    const { transport, stop } = await startConsent();
    await botSpeaks(transport);
    await answerUnclearly(transport);

    transport.emit('local.input_speech.started');
    transport.emit('session.input_transcript.delta', 'えっと');
    transport.emit('local.input_speech.stopped');
    await botSpeaks(transport);
    await jest.advanceTimersByTimeAsync(20000);
    expect(transport.timesInstructed(RECORDING_CONSENT_QUESTION)).toBe(1);

    await jest.advanceTimersByTimeAsync(15000);
    await botSpeaks(transport);
    await botSpeaks(transport);
    expect(transport.timesInstructed(RECORDING_CONSENT_QUESTION)).toBe(2);
    await stop();
  });

  it('speaks both the apology and the question when nobody speaks', async () => {
    const { transport, stop } = await startConsent();
    await botSpeaks(transport);
    await answerUnclearly(transport);
    await botSpeaks(transport);
    await botSpeaks(transport);

    expect(transport.timesInstructed(APOLOGY)).toBe(1);
    expect(transport.timesInstructed(RECORDING_CONSENT_QUESTION)).toBe(2);
    await stop();
  });
});

const answerWith = async (
  transport: FakeTransport,
  useCase: VoiceConsentSessionRunUseCase,
  utterance: string,
): Promise<void> => {
  transport.emit('local.input_speech.started');
  transport.emit('session.input_transcript.delta', utterance);
  useCase.noteCaption({
    timestamp: 't',
    speaker: 'Guest Taro',
    text: utterance,
  });
  transport.emit('local.input_speech.stopped');
  await jest.advanceTimersByTimeAsync(5000);
};

const isSettled = async (promise: Promise<unknown>): Promise<boolean> => {
  let settled = false;
  void promise.then(() => {
    settled = true;
  });
  await jest.advanceTimersByTimeAsync(0);
  return settled;
};

describe('consent answers spoken before the question is voiced', () => {
  jest.setTimeout(60000);
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it.each([
    [
      'an approval said right after the greeting',
      'はい、録画して大丈夫です。お願いします',
    ],
    ['a reply to the greeting', 'はい、よろしくお願いします'],
  ])(
    'does not take %s as the answer while the question is not yet voiced',
    async (_label, utterance) => {
      const { transport, useCase, consent, stop } = await startConsent();
      await answerWith(transport, useCase, utterance);
      await jest.advanceTimersByTimeAsync(15000);
      expect(await isSettled(consent)).toBe(false);
      expect(transport.timesInstructed(RECORDING_CONSENT_QUESTION)).toBe(1);

      await botSpeaks(transport);
      await answerWith(transport, useCase, 'はい、お願いします');
      await botSpeaks(transport);
      await botSpeaks(transport);
      await expect(consent).resolves.toBe('granted');
      await stop();
    },
  );

  it('keeps a clear refusal said before the question as the refusal', async () => {
    const { transport, useCase, stop } = await startConsent();
    await answerWith(transport, useCase, 'いいえ、録画は結構です');
    await botSpeaks(transport);
    await jest.advanceTimersByTimeAsync(2000);
    expect(transport.timesInstructed(RECORDING_CONSENT_QUESTION)).toBe(1);
    expect(transport.timesInstructed(TRANSCRIPTION_CONSENT_QUESTION)).toBe(1);
    await stop();
  });

  it('does not take a transcription approval said before the transcription question is voiced', async () => {
    const { transport, useCase, consent, stop } = await startConsent();
    await botSpeaks(transport);
    await answerWith(transport, useCase, '録画して大丈夫です');
    expect(transport.timesInstructed(TRANSCRIPTION_CONSENT_QUESTION)).toBe(1);
    await answerWith(transport, useCase, 'はい、お願いします');
    await jest.advanceTimersByTimeAsync(15000);
    expect(await isSettled(consent)).toBe(false);

    await botSpeaks(transport);
    await answerWith(transport, useCase, 'はい、大丈夫です');
    await botSpeaks(transport);
    await botSpeaks(transport);
    await expect(consent).resolves.toBe('granted');
    await stop();
  });
});
