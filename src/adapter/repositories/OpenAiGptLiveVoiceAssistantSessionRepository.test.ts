import {
  OPENAI_LIVE_SESSIONS_URL,
  OpenAiGptLiveVoiceAssistantSessionRepository,
  buildLiveSessionRequestBody,
  COMPLETE_ANSWER_SETTLE_MS,
  MAX_ACTIVE_SPEECH_SETTLE_MS,
  MAX_SESSION_RECONNECTS,
  SHORT_ANSWER_SETTLE_MS,
  TRANSCRIPT_SETTLE_MS,
} from './OpenAiGptLiveVoiceAssistantSessionRepository';
import { GptLiveAudioTransport } from './GptLiveAudioTransport';
import { isFastAnswer } from './OpenAiGptLiveVoiceAssistantSessionRepository';
import { classifyConsentAnswer } from '../../domain/usecases/VoiceConsentAnswerClassifyUseCase';
import { ConversationRecordUseCase } from '../../domain/usecases/ConversationRecordUseCase';
import {
  ConversationLogEntry,
  ConversationLogRepository,
} from '../../domain/usecases/ConversationLogRepository';
import { RecordingScreenPresenter } from '../../domain/usecases/adapter-interfaces/RecordingScreenPresenter';

class FakeTransport implements GptLiveAudioTransport {
  handler: ((event: Record<string, unknown>) => void) | null = null;
  events: Record<string, unknown>[] = [];
  mutedStates: boolean[] = [];
  appliedAnswers: string[] = [];
  closeCount = 0;
  setOutputMuted = (muted: boolean): void => {
    this.mutedStates.push(muted);
  };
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

const acceptLastSpeech = (transport: FakeTransport): void => {
  const event = [...transport.events]
    .reverse()
    .find(
      (candidate: Record<string, unknown>) =>
        candidate.type === 'session.instructions.append',
    );
  if (event === undefined) throw new Error('speech append was not sent');
  transport.handler?.({
    type: 'session.instructions.appended',
    client_event_id: event.event_id,
  });
};

describe('classifyConsentAnswer', () => {
  it.each([
    ['はい', { recording: 'ok', transcription: 'ok' }],
    ['いいえ', { recording: 'refused', transcription: 'unclear' }],
    [
      'はい、録画して大丈夫です。お願いします',
      { recording: 'ok', transcription: 'ok' },
    ],
    [
      'いえ、録画は結構です',
      { recording: 'refused', transcription: 'unclear' },
    ],
    [
      'いいえ、録画も文字起こしも結構です',
      { recording: 'refused', transcription: 'refused' },
    ],
    ['録画はちょっと', { recording: 'refused', transcription: 'unclear' }],
    [
      '録画はなしで、文字起こしだけお願いします',
      { recording: 'refused', transcription: 'ok' },
    ],
    ['結構です', { recording: 'unclear', transcription: 'unclear' }],
    ['大丈夫です', { recording: 'ok', transcription: 'ok' }],
    ['何に使うんですか', { recording: 'unclear', transcription: 'unclear' }],
  ])('classifies %j as %j', (utterance, expected) => {
    expect(
      classifyConsentAnswer(utterance, 'recording-and-transcription'),
    ).toEqual(expected);
  });
});

describe('OpenAiGptLiveVoiceAssistantSessionRepository', () => {
  it('mutes a backchannel after its text arrives and releases the full utterance when it grows', async () => {
    jest.useFakeTimers();
    try {
      const transport = new FakeTransport();
      const repository = buildRepository(transport);
      await repository.open({ instructions: 'listen' });
      const speeches: Record<string, unknown>[] = [];
      repository.listenForSpeech((speech) => speeches.push(speech));

      transport.handler?.({
        type: 'session.input_transcript.delta',
        delta: 'さん',
      });
      transport.handler?.({
        type: 'session.output_transcript.delta',
        delta: 'はい',
      });
      transport.handler?.({ type: 'local.input_speech.started' });
      transport.handler?.({
        type: 'session.output_transcript.delta',
        delta: '。',
      });
      transport.handler?.({ type: 'local.output_speech.started' });

      expect(transport.mutedStates).toEqual([true]);
      expect(speeches.filter((speech) => speech.speakerRole === 'bot')).toEqual(
        [],
      );

      transport.handler?.({
        type: 'session.output_transcript.delta',
        delta: 'ロボットです。',
      });

      expect(transport.mutedStates).toEqual([true, false]);
      expect(speeches.filter((speech) => speech.speakerRole === 'bot')).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            speakerRole: 'bot',
            text: 'はい。ロボットです。',
            completed: false,
          }),
        ]),
      );
    } finally {
      jest.useRealTimers();
    }
  });

  it('mutes a lone backchannel, then emits frames when it grows and resolves later speech', async () => {
    jest.useFakeTimers();
    try {
      const transport = new FakeTransport();
      const repository = buildRepository(transport);
      await repository.open({ instructions: 'listen' });
      const speeches: Record<string, unknown>[] = [];
      repository.listenForSpeech((speech) => speeches.push(speech));

      transport.handler?.({
        type: 'session.output_transcript.delta',
        delta: 'はい',
      });
      transport.handler?.({ type: 'local.output_speech.started' });
      transport.handler?.({
        type: 'session.output_transcript.delta',
        delta: '。ロボットです。',
      });
      transport.handler?.({ type: 'local.output_speech.stopped' });

      expect(speeches.filter((speech) => speech.speakerRole === 'bot')).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            speakerRole: 'bot',
            text: '',
            completed: false,
          }),
          expect.objectContaining({
            speakerRole: 'bot',
            text: 'はい。ロボットです。',
            completed: false,
          }),
          expect.objectContaining({
            speakerRole: 'bot',
            text: '',
            completed: true,
          }),
        ]),
      );

      let resolved = false;
      void repository.speak('closing').then(() => (resolved = true));
      acceptLastSpeech(transport);
      transport.handler?.({ type: 'local.output_speech.started' });
      transport.handler?.({ type: 'local.output_speech.stopped' });
      await jest.advanceTimersByTimeAsync(1500);
      await Promise.resolve();
      expect(resolved).toBe(true);
    } finally {
      jest.useRealTimers();
    }
  });

  it('does not let a settled muted backchannel suppress the next utterance end', async () => {
    jest.useFakeTimers();
    try {
      const transport = new FakeTransport();
      const repository = buildRepository(transport);
      await repository.open({ instructions: 'listen' });
      const speeches: Record<string, unknown>[] = [];
      repository.listenForSpeech((speech) => speeches.push(speech));
      transport.handler?.({
        type: 'session.output_transcript.delta',
        delta: 'はい。',
      });
      await jest.advanceTimersByTimeAsync(TRANSCRIPT_SETTLE_MS);
      transport.handler?.({
        type: 'session.output_transcript.delta',
        delta: '本題です。',
      });
      transport.handler?.({ type: 'local.output_speech.started' });
      transport.handler?.({ type: 'local.output_speech.stopped' });
      expect(speeches).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ speakerRole: 'bot', completed: true }),
        ]),
      );
    } finally {
      jest.useRealTimers();
    }
  });

  it('does not mute a backchannel after a long answer is already speaking', async () => {
    jest.useFakeTimers();
    try {
      const transport = new FakeTransport();
      const repository = buildRepository(transport);
      await repository.open({ instructions: 'listen' });
      transport.handler?.({
        type: 'session.output_transcript.delta',
        delta: '長い回答です。',
      });
      transport.handler?.({ type: 'local.output_speech.started' });
      await jest.advanceTimersByTimeAsync(TRANSCRIPT_SETTLE_MS);
      transport.handler?.({
        type: 'session.output_transcript.delta',
        delta: 'はい。',
      });
      expect(transport.mutedStates).toEqual([]);
    } finally {
      jest.useRealTimers();
    }
  });

  it('mutes a new lone backchannel after an earlier textless-start utterance ends', async () => {
    jest.useFakeTimers();
    try {
      const transport = new FakeTransport();
      const repository = buildRepository(transport);
      await repository.open({ instructions: 'listen' });
      transport.handler?.({ type: 'local.output_speech.started' });
      transport.handler?.({
        type: 'session.output_transcript.delta',
        delta: '回答です。',
      });
      transport.handler?.({ type: 'local.output_speech.stopped' });
      await jest.advanceTimersByTimeAsync(TRANSCRIPT_SETTLE_MS);
      transport.handler?.({
        type: 'session.output_transcript.delta',
        delta: 'はい。',
      });
      expect(transport.mutedStates).toEqual([true]);
    } finally {
      jest.useRealTimers();
    }
  });

  it('holds a backchannel prefix without muting sound or notifying speech listeners', async () => {
    jest.useFakeTimers();
    try {
      const transport = new FakeTransport();
      const repository = buildRepository(transport);
      await repository.open({ instructions: 'listen' });
      const speeches: Record<string, unknown>[] = [];
      repository.listenForSpeech((speech) => speeches.push(speech));

      transport.handler?.({
        type: 'session.output_transcript.delta',
        delta: 'は',
      });
      transport.handler?.({ type: 'local.output_speech.started' });

      expect(transport.mutedStates).toEqual([]);
      expect(speeches).toEqual([]);
    } finally {
      jest.useRealTimers();
    }
  });

  it('keeps an utterance that starts speaking before text in the transcript and never mutes it', async () => {
    jest.useFakeTimers();
    try {
      const transport = new FakeTransport();
      const repository = buildRepository(transport);
      await repository.open({ instructions: 'listen' });
      const speeches: Record<string, unknown>[] = [];
      repository.listenForSpeech((speech) => speeches.push(speech));

      transport.handler?.({ type: 'local.output_speech.started' });
      transport.handler?.({
        type: 'session.output_transcript.delta',
        delta: 'はい。',
      });
      transport.handler?.({ type: 'local.output_speech.stopped' });

      expect(transport.mutedStates).toEqual([]);
      expect(speeches).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ speakerRole: 'bot', text: 'はい。' }),
        ]),
      );
    } finally {
      jest.useRealTimers();
    }
  });

  it('does not let a muted backchannel stop resolve an instructed speech promise', async () => {
    jest.useFakeTimers();
    try {
      const transport = new FakeTransport();
      const repository = buildRepository(transport);
      await repository.open({ instructions: 'listen' });
      transport.handler?.({
        type: 'session.output_transcript.delta',
        delta: 'はい',
      });
      transport.handler?.({ type: 'local.output_speech.started' });
      const speaking = repository.speak('closing');
      await Promise.resolve();
      transport.handler?.({ type: 'local.output_speech.stopped' });
      let resolved = false;
      void speaking.then(() => {
        resolved = true;
      });
      await Promise.resolve();

      expect(resolved).toBe(false);
    } finally {
      jest.useRealTimers();
    }
  });

  it('resolves speak only after the sent text voice has stopped', async () => {
    jest.useFakeTimers();
    try {
      const transport = new FakeTransport();
      const repository = buildRepository(transport);
      await repository.open({ instructions: 'listen' });

      let resolved = false;
      void repository.speak('closing').then(() => {
        resolved = true;
      });
      await jest.advanceTimersByTimeAsync(1000);

      expect(resolved).toBe(false);
      acceptLastSpeech(transport);
      transport.handler?.({ type: 'local.output_speech.started' });
      await jest.advanceTimersByTimeAsync(1000);
      expect(resolved).toBe(false);
      transport.handler?.({ type: 'local.output_speech.stopped' });
      await jest.advanceTimersByTimeAsync(1500);

      expect(resolved).toBe(true);
    } finally {
      jest.useRealTimers();
    }
  });

  it('resolves speak after ten seconds when no output speech starts', async () => {
    jest.useFakeTimers();
    try {
      const transport = new FakeTransport();
      const logError = jest.fn();
      const repository = new OpenAiGptLiveVoiceAssistantSessionRepository({
        fetch: async () => response({ transport: { sdp: 'answer-sdp' } }),
        readApiKey: () => 'test-key',
        transport,
        logError,
      });
      await repository.open({ instructions: 'listen' });

      let resolved = false;
      void repository.speak('closing').then(() => {
        resolved = true;
      });
      acceptLastSpeech(transport);
      await jest.advanceTimersByTimeAsync(9999);
      expect(resolved).toBe(false);
      await jest.advanceTimersByTimeAsync(1);

      expect(resolved).toBe(true);
      expect(logError).toHaveBeenCalledWith(
        'No local output speech event received.',
      );
    } finally {
      jest.useRealTimers();
    }
  });

  it('ignores an unrelated stop and requires acceptance before resolving', async () => {
    jest.useFakeTimers();
    try {
      const transport = new FakeTransport();
      const repository = buildRepository(transport);
      await repository.open({ instructions: 'listen' });
      let resolved = false;
      void repository.speak('closing').then(() => {
        resolved = true;
      });
      transport.handler?.({ type: 'local.output_speech.stopped' });
      await Promise.resolve();
      expect(resolved).toBe(false);
      acceptLastSpeech(transport);
      transport.handler?.({ type: 'local.output_speech.started' });
      transport.handler?.({ type: 'local.output_speech.stopped' });
      await jest.advanceTimersByTimeAsync(1499);
      expect(resolved).toBe(false);
      await jest.advanceTimersByTimeAsync(1);
      expect(resolved).toBe(true);
    } finally {
      jest.useRealTimers();
    }
  });

  it('does not complete during a pause and waits for the end quiet period', async () => {
    jest.useFakeTimers();
    try {
      const transport = new FakeTransport();
      const repository = buildRepository(transport);
      await repository.open({ instructions: 'listen' });
      let resolved = false;
      void repository.speak('closing').then(() => {
        resolved = true;
      });
      acceptLastSpeech(transport);
      transport.handler?.({ type: 'local.output_speech.started' });
      transport.handler?.({ type: 'local.output_speech.stopped' });
      await jest.advanceTimersByTimeAsync(1000);
      transport.handler?.({ type: 'local.output_speech.started' });
      expect(resolved).toBe(false);
      transport.handler?.({ type: 'local.output_speech.stopped' });
      await jest.advanceTimersByTimeAsync(1499);
      expect(resolved).toBe(false);
      await jest.advanceTimersByTimeAsync(1);
      expect(resolved).toBe(true);
    } finally {
      jest.useRealTimers();
    }
  });

  it('does not complete while a later speech start keeps audio sounding', async () => {
    jest.useFakeTimers();
    try {
      const transport = new FakeTransport();
      const repository = buildRepository(transport);
      await repository.open({ instructions: 'listen' });
      let resolved = false;
      void repository.speak('closing').then(() => {
        resolved = true;
      });
      acceptLastSpeech(transport);
      transport.handler?.({ type: 'local.output_speech.started' });
      transport.handler?.({ type: 'local.output_speech.stopped' });
      await jest.advanceTimersByTimeAsync(1400);
      transport.handler?.({ type: 'local.output_speech.started' });
      await jest.advanceTimersByTimeAsync(2000);
      const remainedPending = !resolved;
      transport.handler?.({ type: 'local.output_speech.stopped' });
      await jest.advanceTimersByTimeAsync(1500);
      expect(remainedPending).toBe(true);
    } finally {
      jest.useRealTimers();
    }
  });

  it('uses matching transcript text as the speech start and bounds an unfinished sentence', async () => {
    jest.useFakeTimers();
    try {
      const transport = new FakeTransport();
      const logError = jest.fn();
      const repository = new OpenAiGptLiveVoiceAssistantSessionRepository({
        fetch: async () => response({ transport: { sdp: 'answer-sdp' } }),
        readApiKey: () => 'test-key',
        transport,
        logError,
      });
      await repository.open({ instructions: 'listen' });
      let resolved = false;
      void repository.speak('承知いたします。').then(() => {
        resolved = true;
      });
      acceptLastSpeech(transport);
      transport.handler?.({
        type: 'session.output_transcript.delta',
        delta: '、承知いたします。',
      });
      await jest.advanceTimersByTimeAsync(29999);
      expect(resolved).toBe(false);
      await jest.advanceTimersByTimeAsync(1);
      expect(resolved).toBe(true);
      expect(logError).toHaveBeenCalledWith(
        'Output speech did not stop before the timeout.',
      );
    } finally {
      jest.useRealTimers();
    }
  });

  it('keeps output muted until the accepted sentence starts during exclusive speech', async () => {
    jest.useFakeTimers();
    try {
      const transport = new FakeTransport();
      const repository = buildRepository(transport);
      await repository.open({ instructions: 'listen' });
      const speeches: Record<string, unknown>[] = [];
      repository.listenForSpeech((speech) => speeches.push(speech));
      repository.beginExclusiveSpeech();
      expect(transport.mutedStates).toEqual([true]);
      transport.handler?.({ type: 'local.output_speech.started' });
      expect(transport.mutedStates).toEqual([true]);
      const speaking = repository.speak('承知いたします。');
      acceptLastSpeech(transport);
      transport.handler?.({ type: 'local.output_speech.started' });
      expect(transport.mutedStates).toEqual([true, false]);
      expect(speeches.filter((speech) => speech.instructed !== true)).toEqual([
        expect.objectContaining({
          speakerRole: 'bot',
          text: '',
          completed: false,
        }),
      ]);
      transport.handler?.({ type: 'local.output_speech.stopped' });
      await jest.advanceTimersByTimeAsync(1500);
      await speaking;
      expect(transport.mutedStates).toEqual([true, false, true]);
      repository.endExclusiveSpeech();
      expect(transport.mutedStates).toEqual([true, false, true, false]);
    } finally {
      jest.useRealTimers();
    }
  });

  it('unmutes on a consistent transcript prefix and re-mutes on divergence', async () => {
    jest.useFakeTimers();
    try {
      const transport = new FakeTransport();
      const repository = buildRepository(transport);
      await repository.open({ instructions: 'listen' });
      repository.beginExclusiveSpeech();
      void repository.speak('承知いたしました。');
      acceptLastSpeech(transport);

      transport.handler?.({
        type: 'session.output_transcript.delta',
        delta: '承',
      });
      expect(transport.mutedStates).toEqual([true, false]);

      transport.handler?.({
        type: 'session.output_transcript.delta',
        delta: '別の言葉',
      });
      expect(transport.mutedStates).toEqual([true, false, true]);
    } finally {
      jest.useRealTimers();
    }
  });

  it('uses transcript received before acceptance to start exclusive speech', async () => {
    jest.useFakeTimers();
    try {
      const transport = new FakeTransport();
      const repository = buildRepository(transport);
      await repository.open({ instructions: 'listen' });
      repository.beginExclusiveSpeech();
      void repository.speak('承知いたしました。');
      transport.handler?.({
        type: 'session.output_transcript.delta',
        delta: '承知いたしました。',
      });

      expect(transport.mutedStates).toEqual([true]);
      acceptLastSpeech(transport);

      expect(transport.mutedStates).toEqual([true, false]);
    } finally {
      jest.useRealTimers();
    }
  });

  it('keeps model-owned words muted when local speech starts after acceptance', async () => {
    jest.useFakeTimers();
    try {
      const transport = new FakeTransport();
      const repository = buildRepository(transport);
      await repository.open({ instructions: 'listen' });
      repository.beginExclusiveSpeech();
      void repository.speak('承知いたしました。');
      acceptLastSpeech(transport);
      transport.handler?.({
        type: 'session.output_transcript.delta',
        delta: '承知しました。',
      });
      transport.handler?.({ type: 'local.output_speech.started' });

      expect(transport.mutedStates).toEqual([true]);
    } finally {
      jest.useRealTimers();
    }
  });

  it('unmutes after model-owned words when the accepted sentence follows audio start', async () => {
    jest.useFakeTimers();
    try {
      const transport = new FakeTransport();
      const repository = buildRepository(transport);
      await repository.open({ instructions: 'listen' });
      repository.beginExclusiveSpeech();
      void repository.speak('承知いたしました。');
      acceptLastSpeech(transport);
      transport.handler?.({
        type: 'session.output_transcript.delta',
        delta: '承知しました。',
      });
      transport.handler?.({ type: 'local.output_speech.started' });
      transport.handler?.({
        type: 'session.output_transcript.delta',
        delta: '承知いたしました。',
      });

      expect(transport.mutedStates).toEqual([true, false]);
    } finally {
      jest.useRealTimers();
    }
  });

  it('unmutes when model-owned transcript arrives before acceptance and the accepted sentence follows', async () => {
    jest.useFakeTimers();
    try {
      const transport = new FakeTransport();
      const repository = buildRepository(transport);
      await repository.open({ instructions: 'listen' });
      repository.beginExclusiveSpeech();
      void repository.speak('承知いたしました。');
      transport.handler?.({
        type: 'session.output_transcript.delta',
        delta: '承知しました。',
      });
      acceptLastSpeech(transport);
      transport.handler?.({ type: 'local.output_speech.started' });
      transport.handler?.({
        type: 'session.output_transcript.delta',
        delta: '承知いたしました。',
      });

      expect(transport.mutedStates).toEqual([true, false]);
    } finally {
      jest.useRealTimers();
    }
  });

  it('unmutes when the accepted sentence first four characters arrive in chunks after audio starts', async () => {
    jest.useFakeTimers();
    try {
      const transport = new FakeTransport();
      const repository = buildRepository(transport);
      await repository.open({ instructions: 'listen' });
      repository.beginExclusiveSpeech();
      void repository.speak('承知いたしました。');
      acceptLastSpeech(transport);
      transport.handler?.({
        type: 'session.output_transcript.delta',
        delta: '承知しました。',
      });
      transport.handler?.({ type: 'local.output_speech.started' });
      transport.handler?.({
        type: 'session.output_transcript.delta',
        delta: '承',
      });
      transport.handler?.({
        type: 'session.output_transcript.delta',
        delta: '知いた',
      });

      expect(transport.mutedStates).toEqual([true, false]);
    } finally {
      jest.useRealTimers();
    }
  });

  it('does not emit a voice start when transcript-only unmute releases a held frame', async () => {
    jest.useFakeTimers();
    try {
      const transport = new FakeTransport();
      const repository = buildRepository(transport);
      await repository.open({ instructions: 'listen' });
      const speeches: Record<string, unknown>[] = [];
      repository.listenForSpeech((speech) => speeches.push(speech));
      repository.beginExclusiveSpeech();
      transport.handler?.({ type: 'local.output_speech.started' });
      void repository.speak('承知いたしました。');
      acceptLastSpeech(transport);
      transport.handler?.({
        type: 'session.output_transcript.delta',
        delta: '承',
      });

      expect(
        speeches.filter(
          (speech) =>
            speech.speakerRole === 'bot' &&
            speech.instructed !== true &&
            speech.text === '',
        ),
      ).toEqual([]);
    } finally {
      jest.useRealTimers();
    }
  });

  it('mutes immediately after exclusive speech settles', async () => {
    jest.useFakeTimers();
    try {
      const transport = new FakeTransport();
      const repository = buildRepository(transport);
      await repository.open({ instructions: 'listen' });
      repository.beginExclusiveSpeech();
      const speaking = repository.speak('承知いたしました。');
      acceptLastSpeech(transport);
      transport.handler?.({ type: 'local.output_speech.started' });
      transport.handler?.({ type: 'local.output_speech.stopped' });
      await jest.advanceTimersByTimeAsync(1500);
      await speaking;

      expect(transport.mutedStates).toEqual([true, false, true]);
      transport.handler?.({ type: 'local.input_speech.started' });
      expect(transport.mutedStates).toEqual([true, false, true]);
    } finally {
      jest.useRealTimers();
    }
  });

  it('suppresses unrelated output after an instructed sentence even when its transcript is contiguous', async () => {
    jest.useFakeTimers();
    try {
      const transport = new FakeTransport();
      const repository = buildRepository(transport);
      await repository.open({ instructions: 'listen' });
      const speeches: Record<string, unknown>[] = [];
      repository.listenForSpeech((speech) => speeches.push(speech));
      repository.beginExclusiveSpeech();
      const speaking = repository.speak('承知いたします。');
      acceptLastSpeech(transport);
      transport.handler?.({ type: 'local.output_speech.started' });
      transport.handler?.({
        type: 'session.output_transcript.delta',
        delta: '承知いたします。',
      });
      transport.handler?.({ type: 'local.output_speech.stopped' });
      await jest.advanceTimersByTimeAsync(1500);
      await speaking;
      const speechCountAfterInstruction = speeches.length;

      transport.handler?.({ type: 'local.output_speech.started' });
      transport.handler?.({
        type: 'session.output_transcript.delta',
        delta: '承知いたします。録画は行いません。',
      });
      await jest.advanceTimersByTimeAsync(TRANSCRIPT_SETTLE_MS);

      expect(speeches.slice(speechCountAfterInstruction)).toEqual([]);
      expect(transport.mutedStates).toEqual([true, false, true]);
    } finally {
      jest.useRealTimers();
    }
  });

  it('keeps the accepted sentence audible in the replay ordering while suppressing prior model speech', async () => {
    jest.useFakeTimers();
    try {
      const transport = new FakeTransport();
      const repository = buildRepository(transport);
      await repository.open({ instructions: 'listen' });
      const speeches: Record<string, unknown>[] = [];
      repository.listenForSpeech((speech) => speeches.push(speech));
      repository.beginExclusiveSpeech();
      transport.handler?.({ type: 'local.output_speech.started' });
      transport.handler?.({
        type: 'session.output_transcript.delta',
        delta: '承知しました。録画は行いません。',
      });
      const speaking = repository.speak('録画を停止してください。');
      transport.handler?.({
        type: 'session.output_transcript.delta',
        delta: '録画は行いません。',
      });
      transport.handler?.({ type: 'local.output_speech.stopped' });
      acceptLastSpeech(transport);
      transport.handler?.({ type: 'local.output_speech.started' });
      transport.handler?.({
        type: 'session.output_transcript.delta',
        delta: '録画を停止してください。',
      });
      transport.handler?.({ type: 'local.output_speech.stopped' });
      await jest.advanceTimersByTimeAsync(1500);
      await speaking;

      expect(speeches).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            speakerRole: 'bot',
            text: '録画を停止してください。',
          }),
        ]),
      );
      expect(
        speeches.some(
          (speech) =>
            speech.instructed !== true &&
            speech.text ===
              '承知しました。録画は行いません。録画は行いません。',
        ),
      ).toBe(false);
      expect(transport.mutedStates).toEqual([true, false, true]);
    } finally {
      jest.useRealTimers();
    }
  });

  it('records each exclusive output mute transition without spoken text before consent settles', async () => {
    jest.useFakeTimers();
    try {
      const transport = new FakeTransport();
      const recordEvent = jest.fn();
      const repository = new OpenAiGptLiveVoiceAssistantSessionRepository({
        fetch: async () => response({ transport: { sdp: 'answer-sdp' } }),
        readApiKey: () => 'test-key',
        transport,
        logError: jest.fn(),
        recordEvent,
      });
      await repository.open({ instructions: 'listen' });
      repository.beginExclusiveSpeech();
      expect(recordEvent).toHaveBeenLastCalledWith({
        type: 'local.output_mute.changed',
        muted: true,
        reason: expect.stringMatching(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
      });

      const speaking = repository.speak('承知いたします。');
      acceptLastSpeech(transport);
      transport.handler?.({ type: 'local.output_speech.started' });
      transport.handler?.({
        type: 'session.output_transcript.delta',
        delta: '承知いたします。',
      });
      transport.handler?.({ type: 'local.output_speech.stopped' });
      await jest.advanceTimersByTimeAsync(1500);
      await speaking;
      repository.endExclusiveSpeech();

      const muteEvents = recordEvent.mock.calls
        .map(([event]) => event)
        .filter(
          (event) =>
            (event as Record<string, unknown>).type ===
            'local.output_mute.changed',
        );
      expect(muteEvents).toEqual([
        expect.objectContaining({ muted: true }),
        expect.objectContaining({ muted: false }),
        expect.objectContaining({ muted: true }),
        expect.objectContaining({ muted: false }),
      ]);
      expect(
        muteEvents.every(
          (event) =>
            Object.keys(event).sort().join(',') === 'muted,reason,type',
        ),
      ).toBe(true);
    } finally {
      jest.useRealTimers();
    }
  });

  it('re-mutes settled exclusive speech when unrelated model output arrives', async () => {
    jest.useFakeTimers();
    try {
      const transport = new FakeTransport();
      const repository = buildRepository(transport);
      await repository.open({ instructions: 'listen' });
      repository.beginExclusiveSpeech();
      const speaking = repository.speak('承知いたしました。');
      acceptLastSpeech(transport);
      transport.handler?.({ type: 'local.output_speech.started' });
      transport.handler?.({ type: 'local.output_speech.stopped' });
      await jest.advanceTimersByTimeAsync(1500);
      await speaking;
      transport.handler?.({
        type: 'session.output_transcript.delta',
        delta: '承知しました。',
      });

      expect(transport.mutedStates).toEqual([true, false, true]);
    } finally {
      jest.useRealTimers();
    }
  });

  it('resets the end quiet period when the accepted sentence transcript continues', async () => {
    jest.useFakeTimers();
    try {
      const transport = new FakeTransport();
      const repository = buildRepository(transport);
      await repository.open({ instructions: 'listen' });
      let resolved = false;
      void repository.speak('承知いたしました。').then(() => {
        resolved = true;
      });
      acceptLastSpeech(transport);
      transport.handler?.({ type: 'local.output_speech.started' });
      transport.handler?.({
        type: 'session.output_transcript.delta',
        delta: '承知いたし',
      });
      transport.handler?.({ type: 'local.output_speech.stopped' });
      await jest.advanceTimersByTimeAsync(1000);
      transport.handler?.({
        type: 'session.output_transcript.delta',
        delta: 'ました。',
      });
      await jest.advanceTimersByTimeAsync(1000);
      expect(resolved).toBe(false);
      await jest.advanceTimersByTimeAsync(500);
      expect(resolved).toBe(true);
    } finally {
      jest.useRealTimers();
    }
  });

  it('reports an instructed exclusive sentence when it starts and completes', async () => {
    jest.useFakeTimers();
    try {
      const transport = new FakeTransport();
      const repository = buildRepository(transport);
      await repository.open({ instructions: 'listen' });
      const speeches: Record<string, unknown>[] = [];
      repository.listenForSpeech((speech) => speeches.push(speech));
      repository.beginExclusiveSpeech();
      const speaking = repository.speak('承知いたします。');
      acceptLastSpeech(transport);
      transport.handler?.({ type: 'local.output_speech.started' });
      transport.handler?.({ type: 'local.output_speech.stopped' });
      await jest.advanceTimersByTimeAsync(1500);
      await speaking;
      expect(speeches).toEqual([
        expect.objectContaining({
          speakerRole: 'bot',
          text: '承知いたします。',
          instructed: true,
          completed: false,
        }),
        expect.objectContaining({
          speakerRole: 'bot',
          text: '',
          completed: false,
        }),
        expect.objectContaining({
          speakerRole: 'bot',
          text: '',
          completed: true,
        }),
      ]);
    } finally {
      jest.useRealTimers();
    }
  });

  it('reports the exclusive sentence voice start when output is unmuted', async () => {
    jest.useFakeTimers();
    try {
      const transport = new FakeTransport();
      const repository = buildRepository(transport);
      await repository.open({ instructions: 'listen' });
      const speeches: Record<string, unknown>[] = [];
      repository.listenForSpeech((speech) => speeches.push(speech));
      repository.beginExclusiveSpeech();
      const speaking = repository.speak('承知いたします。');
      acceptLastSpeech(transport);
      const startedAtMs = Date.now();
      transport.handler?.({ type: 'local.output_speech.started' });
      transport.handler?.({ type: 'local.output_speech.stopped' });
      await jest.advanceTimersByTimeAsync(1500);
      await speaking;
      const voiceEvents = speeches.filter(
        (speech) => speech.instructed !== true && speech.text === '',
      );
      const voiceStarts = voiceEvents.filter(
        (speech) => speech.completed === false,
      );
      const voiceStops = voiceEvents.filter(
        (speech) => speech.completed === true,
      );
      expect(voiceStarts).toEqual([
        expect.objectContaining({
          speakerRole: 'bot',
          startedAtMs,
          completed: false,
        }),
      ]);
      expect(voiceStops).toEqual([
        expect.objectContaining({
          speakerRole: 'bot',
          speechId: voiceStarts[0].speechId,
          completed: true,
        }),
      ]);
    } finally {
      jest.useRealTimers();
    }
  });

  it('reports the final transcript of an exclusive sentence after it settles', async () => {
    jest.useFakeTimers();
    try {
      const transport = new FakeTransport();
      const repository = buildRepository(transport);
      await repository.open({ instructions: 'listen' });
      const speeches: Record<string, unknown>[] = [];
      repository.listenForSpeech((speech) => speeches.push(speech));
      repository.beginExclusiveSpeech();
      const speaking = repository.speak('承知いたします。');
      acceptLastSpeech(transport);
      transport.handler?.({ type: 'local.output_speech.started' });
      transport.handler?.({ type: 'local.output_speech.stopped' });
      await jest.advanceTimersByTimeAsync(1500);
      await speaking;
      transport.handler?.({
        type: 'session.output_transcript.delta',
        delta: '承知いたします。',
      });
      await jest.advanceTimersByTimeAsync(TRANSCRIPT_SETTLE_MS);
      expect(speeches).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            speakerRole: 'bot',
            text: '承知いたします。',
            completed: true,
          }),
        ]),
      );
    } finally {
      jest.useRealTimers();
    }
  });

  it('keeps the bot frame and caption when a late customer transcript delta arrives', async () => {
    jest.useFakeTimers();
    try {
      const transport = new FakeTransport();
      const repository = buildRepository(transport);
      await repository.open({ instructions: 'listen' });
      const activeSpeakers: (string | null)[] = [];
      const captions: { speakerName: string; text: string }[] = [];
      const entries: ConversationLogEntry[] = [];
      const recorder = new ConversationRecordUseCase({
        repository: {
          append: async (entry) => {
            entries.push(entry);
          },
          discard: async () => undefined,
        },
        screen: {
          showCaption: async (caption) => {
            captions.push(caption);
          },
          showActiveSpeaker: async (speakerName) => {
            activeSpeakers.push(speakerName);
          },
        },
        sessionEventLog: null,
        botSpeakerName: 'Facilitator',
        now: () => Date.now(),
        log: jest.fn(),
        participantDirectory: {
          listOtherParticipantNames: async () => ['Customer'],
          listActiveSpeakerNames: async () => [],
        },
      });
      await recorder.grantConsent();
      repository.listenForSpeech((speech) => recorder.noteSpeech(speech));

      transport.handler?.({ type: 'local.input_speech.started' });
      transport.handler?.({
        type: 'session.input_transcript.delta',
        delta: '担当の者にご確認',
      });
      transport.handler?.({ type: 'local.input_speech.stopped' });
      transport.handler?.({ type: 'local.output_speech.started' });
      transport.handler?.({
        type: 'session.output_transcript.delta',
        delta: '本日はありがとうございました。',
      });
      transport.handler?.({
        type: 'session.input_transcript.delta',
        delta: 'ください。',
      });

      await jest.advanceTimersByTimeAsync(0);
      expect(captions.at(-1)).toEqual({
        speakerName: 'Facilitator',
        text: '本日はありがとうございました。',
      });
      expect(activeSpeakers.at(-1)).toBe('Facilitator');

      await jest.advanceTimersByTimeAsync(TRANSCRIPT_SETTLE_MS);
      await recorder.flush();

      expect(entries).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            speakerRole: 'participant',
            text: '担当の者にご確認ください。',
          }),
        ]),
      );
      expect(captions.at(-1)).toEqual({
        speakerName: 'Facilitator',
        text: '本日はありがとうございました。',
      });
    } finally {
      jest.useRealTimers();
    }
  });

  it('joins transcript text arriving after speech stopped and starts a new line after speech starts again', async () => {
    jest.useFakeTimers();
    try {
      const transport = new FakeTransport();
      const repository = buildRepository(transport);
      await repository.open({ instructions: 'listen' });
      const entries: ConversationLogEntry[] = [];
      const logRepository: ConversationLogRepository = {
        append: async (entry) => {
          entries.push(entry);
        },
        discard: async () => undefined,
      };
      const recorder = new ConversationRecordUseCase({
        repository: logRepository,
        screen: null,
        sessionEventLog: null,
        botSpeakerName: 'Facilitator',
        now: () => Date.now(),
        log: jest.fn(),
        participantDirectory: {
          listOtherParticipantNames: async () => ['Customer'],
          listActiveSpeakerNames: async () => [],
        },
      });
      await recorder.grantConsent();
      repository.listenForSpeech((speech) => recorder.noteSpeech(speech));
      const utterances: string[] = [];
      repository.listenForUtterances(({ utterance }) =>
        utterances.push(utterance),
      );

      transport.handler?.({ type: 'local.input_speech.started' });
      transport.handler?.({
        type: 'session.input_transcript.delta',
        delta: '会議は何時までです',
      });
      transport.handler?.({ type: 'local.input_speech.stopped' });
      await jest.advanceTimersByTimeAsync(COMPLETE_ANSWER_SETTLE_MS);

      expect(utterances).toEqual(['会議は何時までです']);

      await jest.advanceTimersByTimeAsync(400);
      transport.handler?.({
        type: 'session.input_transcript.delta',
        delta: 'か',
      });
      await jest.advanceTimersByTimeAsync(TRANSCRIPT_SETTLE_MS);

      transport.handler?.({ type: 'local.input_speech.started' });
      transport.handler?.({
        type: 'session.input_transcript.delta',
        delta: '次の議題です',
      });
      transport.handler?.({ type: 'local.input_speech.stopped' });
      await jest.advanceTimersByTimeAsync(TRANSCRIPT_SETTLE_MS);
      await recorder.flush();

      expect(entries.map((entry) => entry.text)).toEqual([
        '会議は何時までですか',
        '次の議題です',
      ]);
      expect(utterances).toEqual(['会議は何時までです', '次の議題です']);
    } finally {
      jest.useRealTimers();
    }
  });

  it('drives customer and bot frames from speech start and stop events', async () => {
    jest.useFakeTimers();
    try {
      const transport = new FakeTransport();
      const repository = buildRepository(transport);
      await repository.open({ instructions: 'listen' });
      const activeSpeakers: (string | null)[] = [];
      let participantNames = ['Customer'];
      const screen: RecordingScreenPresenter = {
        showCaption: async () => undefined,
        showActiveSpeaker: async (speakerName) => {
          activeSpeakers.push(speakerName);
        },
      };
      const recorder = new ConversationRecordUseCase({
        repository: {
          append: async () => undefined,
          discard: async () => undefined,
        },
        screen,
        sessionEventLog: null,
        botSpeakerName: 'Facilitator',
        now: () => Date.now(),
        log: jest.fn(),
        participantDirectory: {
          listOtherParticipantNames: async () => participantNames,
          listActiveSpeakerNames: async () => [],
        },
      });
      repository.listenForSpeech((speech) => recorder.noteSpeech(speech));

      transport.handler?.({ type: 'local.input_speech.started' });
      await recorder.flush();
      expect(activeSpeakers).toEqual(['Customer']);
      transport.handler?.({ type: 'local.input_speech.stopped' });
      await recorder.flush();
      expect(activeSpeakers.at(-1)).toBeNull();

      transport.handler?.({ type: 'local.output_speech.started' });
      await recorder.flush();
      expect(activeSpeakers.at(-1)).toBe('Facilitator');
      transport.handler?.({ type: 'local.output_speech.stopped' });
      await recorder.flush();
      expect(activeSpeakers.at(-1)).toBeNull();

      participantNames = ['Customer A', 'Customer B'];
      transport.handler?.({ type: 'local.input_speech.started' });
      await recorder.flush();
      expect(activeSpeakers.at(-1)).toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });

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
        audio: { output: { voice: 'harema' } },
      },
      transport: { type: 'webrtc', sdp: 'offer-sdp' },
    });
    expect(transport.appliedAnswers).toEqual(['answer-sdp']);
  });

  it('does not set speech eagerness to high in session configuration', async () => {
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

    const openedSession = JSON.parse(String(calls[0].body)).session as Record<
      string,
      unknown
    >;
    expect(openedSession.speech_eagerness).not.toBe('high');
    expect(
      transport.events.filter(
        (event) =>
          event.type === 'session.update' && event.speech_eagerness === 'high',
      ),
    ).toEqual([]);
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

  it('settles a text that already classifies as consent before the full settle delay', async () => {
    jest.useFakeTimers();
    try {
      const transport = new FakeTransport();
      const repository = buildRepository(transport);
      await repository.open({ instructions: 'listen' });
      let reply: unknown;
      void repository
        .waitForConsentReply(30000)
        .then((value) => (reply = value));
      transport.handler?.({
        type: 'session.input_transcript.delta',
        delta: 'はい、録画して大丈夫です',
      });
      transport.handler?.({ type: 'local.input_speech.started' });
      transport.handler?.({ type: 'local.input_speech.stopped' });

      await jest.advanceTimersByTimeAsync(500);
      const earlyReply = reply;
      await jest.advanceTimersByTimeAsync(30000);

      expect(earlyReply).toMatchObject({
        reply: 'ok',
        utterance: 'はい、録画して大丈夫です',
      });
    } finally {
      jest.useRealTimers();
    }
  });

  it('emits one completed participant speech with the full transcript and start time', async () => {
    jest.useFakeTimers();
    try {
      const transport = new FakeTransport();
      const repository = buildRepository(transport);
      await repository.open({ instructions: 'listen' });
      const speeches: unknown[] = [];
      (
        repository as unknown as {
          listenForSpeech: (handler: (speech: unknown) => void) => void;
        }
      ).listenForSpeech((speech) => speeches.push(speech));
      transport.handler?.({
        type: 'session.input_transcript.delta',
        delta: 'いいえ',
      });
      transport.handler?.({
        type: 'session.input_transcript.delta',
        delta: '、録画も文字起こしも結構です',
      });
      await jest.advanceTimersByTimeAsync(TRANSCRIPT_SETTLE_MS);

      const completedSpeeches = speeches.filter(
        (speech) => (speech as { completed: boolean }).completed === true,
      );
      expect(completedSpeeches).toEqual([
        expect.objectContaining({
          speakerRole: 'participant',
          text: 'いいえ、録画も文字起こしも結構です',
          completed: true,
        }),
      ]);
      expect(
        (completedSpeeches[0] as { startedAtMs: number }).startedAtMs,
      ).toEqual(expect.any(Number));
    } finally {
      jest.useRealTimers();
    }
  });

  it('does not judge a short consent prefix before the complete utterance settles', async () => {
    jest.useFakeTimers();
    try {
      const shortTransport = new FakeTransport();
      const shortRepository = buildRepository(shortTransport);
      await shortRepository.open({ instructions: 'listen' });
      let shortReply: unknown;
      void shortRepository
        .waitForConsentReply(30000)
        .then((reply) => (shortReply = reply));
      shortTransport.handler?.({
        type: 'session.input_transcript.delta',
        delta: 'はい',
      });

      await jest.advanceTimersByTimeAsync(300);
      expect(shortReply).toBeUndefined();
      await jest.advanceTimersByTimeAsync(TRANSCRIPT_SETTLE_MS - 300);
      expect(shortReply).toMatchObject({ reply: 'ok', utterance: 'はい' });

      const longTransport = new FakeTransport();
      const longRepository = buildRepository(longTransport);
      await longRepository.open({ instructions: 'listen' });
      let longReply: unknown;
      void longRepository
        .waitForConsentReply(30000)
        .then((reply) => (longReply = reply));
      longTransport.handler?.({
        type: 'session.input_transcript.delta',
        delta: 'はい、録画して大丈夫です',
      });

      await jest.advanceTimersByTimeAsync(300);
      expect(longReply).toBeUndefined();
      await jest.advanceTimersByTimeAsync(TRANSCRIPT_SETTLE_MS - 300);
      expect(longReply).toMatchObject({
        reply: 'ok',
        utterance: 'はい、録画して大丈夫です',
      });
    } finally {
      jest.useRealTimers();
    }
  });

  it('keeps a refusal prefix pending until the full refusal utterance is available', async () => {
    jest.useFakeTimers();
    try {
      const transport = new FakeTransport();
      const repository = buildRepository(transport);
      await repository.open({ instructions: 'listen' });
      let reply: unknown;
      void repository
        .waitForConsentReply(30000)
        .then((value) => (reply = value));
      transport.handler?.({
        type: 'session.input_transcript.delta',
        delta: 'いいえ',
      });
      await jest.advanceTimersByTimeAsync(300);
      expect(reply).toBeUndefined();
      transport.handler?.({
        type: 'session.input_transcript.delta',
        delta: '、録画も文字起こしも結構です',
      });
      await jest.advanceTimersByTimeAsync(TRANSCRIPT_SETTLE_MS);
      expect(reply).toMatchObject({
        reply: 'refused',
        utterance: 'いいえ、録画も文字起こしも結構です',
      });
    } finally {
      jest.useRealTimers();
    }
  });

  it('keeps a growing qualified answer intact until it settles', async () => {
    jest.useFakeTimers();
    try {
      const transport = new FakeTransport();
      const repository = buildRepository(transport);
      await repository.open({ instructions: 'listen' });
      let settledReply: unknown;
      void repository
        .waitForConsentReply(30000)
        .then((reply) => (settledReply = reply));
      transport.handler?.({
        type: 'session.input_transcript.delta',
        delta: 'はい',
      });
      await jest.advanceTimersByTimeAsync(100);
      transport.handler?.({
        type: 'session.input_transcript.delta',
        delta: '、でも録画はちょっと',
      });

      await jest.advanceTimersByTimeAsync(TRANSCRIPT_SETTLE_MS - 1);
      expect(settledReply).toBeUndefined();
      await jest.advanceTimersByTimeAsync(1);
      expect(settledReply).toMatchObject({
        reply: 'refused',
        utterance: 'はい、でも録画はちょっと',
      });
    } finally {
      jest.useRealTimers();
    }
  });

  it('reconnects after an unsolicited session closure and resends unfinished speech', async () => {
    jest.useFakeTimers();
    try {
      const transport = new FakeTransport();
      const fetch = jest.fn(async () =>
        response({ transport: { sdp: 'answer-sdp' } }),
      );
      const repository = new OpenAiGptLiveVoiceAssistantSessionRepository({
        fetch,
        readApiKey: () => 'test-key',
        transport,
        logError: jest.fn(),
      });

      await repository.open({ instructions: 'listen' });
      const speaking = repository.speak('再接続後にもこの文を話します。');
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

      expect(fetch).toHaveBeenCalledTimes(2);
      expect(
        transport.events.filter(
          (event) => event.type === 'session.instructions.append',
        ),
      ).toHaveLength(2);
    } finally {
      jest.useRealTimers();
    }
  });

  it('stops reconnecting after the exported reconnect limit', async () => {
    jest.useFakeTimers();
    try {
      const transport = new FakeTransport();
      const logError = jest.fn();
      const fetch = jest.fn(async () =>
        response({ transport: { sdp: 'answer-sdp' } }),
      );
      const repository = new OpenAiGptLiveVoiceAssistantSessionRepository({
        fetch,
        readApiKey: () => 'test-key',
        transport,
        logError,
      });
      await repository.open({ instructions: 'listen' });

      for (let closure = 0; closure <= MAX_SESSION_RECONNECTS; closure += 1) {
        transport.handler?.({ type: 'session.closed' });
        await jest.advanceTimersByTimeAsync(10);
      }

      expect(fetch).toHaveBeenCalledTimes(1 + MAX_SESSION_RECONNECTS);
      expect(logError).toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  it('does not close the session before an unspoken sentence is spoken to the end', async () => {
    jest.useFakeTimers();
    try {
      const transport = new FakeTransport();
      const repository = buildRepository(transport);
      await repository.open({ instructions: 'listen' });
      const closeSent = (): boolean =>
        transport.events.some((event) => event.type === 'session.close');
      const speaking = repository.speak('それでは失礼いたします。');
      await Promise.resolve();
      acceptLastSpeech(transport);
      transport.handler?.({ type: 'local.output_speech.started' });
      const closing = repository.close();

      await jest.advanceTimersByTimeAsync(1000);
      expect(closeSent()).toBe(false);
      transport.handler?.({
        type: 'session.output_transcript.delta',
        delta: 'それでは失礼いたします。',
      });
      await jest.advanceTimersByTimeAsync(TRANSCRIPT_SETTLE_MS);
      transport.handler?.({ type: 'local.output_speech.stopped' });
      await jest.advanceTimersByTimeAsync(1500);
      await speaking;
      await closing;

      expect(closeSent()).toBe(true);
    } finally {
      jest.useRealTimers();
    }
  });

  it('waits for a spoken sentence and its quiet period before closing without a timeout log', async () => {
    jest.useFakeTimers();
    try {
      const transport = new FakeTransport();
      const logError = jest.fn();
      const repository = new OpenAiGptLiveVoiceAssistantSessionRepository({
        fetch: async () => response({ transport: { sdp: 'answer-sdp' } }),
        readApiKey: () => 'test-key',
        transport,
        logError,
      });
      await repository.open({ instructions: 'listen' });
      const speaking = repository.speak('それでは失礼いたします。');
      acceptLastSpeech(transport);
      transport.handler?.({ type: 'local.output_speech.started' });
      const closing = repository.close();

      await jest.advanceTimersByTimeAsync(5999);
      expect(transport.closeCount).toBe(0);
      expect(logError).not.toHaveBeenCalledWith(
        'Timed out waiting for spoken sentence.',
      );
      transport.handler?.({ type: 'local.output_speech.stopped' });
      await jest.advanceTimersByTimeAsync(1499);
      expect(transport.closeCount).toBe(0);
      await jest.advanceTimersByTimeAsync(1);
      await speaking;
      await closing;

      expect(transport.closeCount).toBe(1);
      expect(logError).not.toHaveBeenCalledWith(
        'Timed out waiting for spoken sentence.',
      );
    } finally {
      jest.useRealTimers();
    }
  });

  it('settles a started sentence after thirty seconds without a stop event and closes', async () => {
    jest.useFakeTimers();
    try {
      const transport = new FakeTransport();
      const repository = buildRepository(transport);
      await repository.open({ instructions: 'listen' });
      const speaking = repository.speak('それでは失礼いたします。');
      acceptLastSpeech(transport);
      transport.handler?.({ type: 'local.output_speech.started' });
      const closing = repository.close();

      await jest.advanceTimersByTimeAsync(29999);
      expect(transport.closeCount).toBe(0);
      await jest.advanceTimersByTimeAsync(1);
      await speaking;
      await closing;

      expect(transport.closeCount).toBe(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it('opens already sounding exclusive audio at the post-acceptance sentence transcript', async () => {
    jest.useFakeTimers();
    try {
      const transport = new FakeTransport();
      const repository = buildRepository(transport);
      await repository.open({ instructions: 'listen' });
      const speeches: Record<string, unknown>[] = [];
      repository.listenForSpeech((speech) => speeches.push(speech));
      repository.beginExclusiveSpeech();
      transport.handler?.({ type: 'local.output_speech.started' });
      const speaking = repository.speak('承知いたします。');
      acceptLastSpeech(transport);
      transport.handler?.({
        type: 'session.output_transcript.delta',
        delta: '承知いたします。',
      });
      transport.handler?.({ type: 'local.output_speech.stopped' });

      expect(transport.mutedStates).toEqual([true, false]);
      expect(
        speeches.filter(
          (speech) =>
            speech.speakerRole === 'bot' &&
            speech.instructed !== true &&
            speech.text !== '',
        ),
      ).toEqual([
        expect.objectContaining({
          text: '承知いたします。',
          completed: false,
        }),
      ]);
      await jest.advanceTimersByTimeAsync(1500);
      await speaking;
    } finally {
      jest.useRealTimers();
    }
  });

  it('keeps appended instructions after reconnecting the session', async () => {
    jest.useFakeTimers();
    try {
      const transport = new FakeTransport();
      const requests: string[] = [];
      const repository = new OpenAiGptLiveVoiceAssistantSessionRepository({
        fetch: async (_url, init) => {
          requests.push(String(init?.body));
          return response({ transport: { sdp: 'answer-sdp' } });
        },
        readApiKey: () => 'test-key',
        transport,
        logError: jest.fn(),
      });
      await repository.open({ instructions: 'initial instructions' });
      repository.appendInstructions('The current agenda item changed.');
      transport.handler?.({ type: 'session.closed' });
      await jest.advanceTimersByTimeAsync(10);

      expect(requests).toHaveLength(2);
      expect(requests[1]).toContain('The current agenda item changed.');
    } finally {
      jest.useRealTimers();
    }
  });

  it('closes and logs when the sentence is never spoken', async () => {
    jest.useFakeTimers();
    try {
      const transport = new FakeTransport();
      const logError = jest.fn();
      const repository = new OpenAiGptLiveVoiceAssistantSessionRepository({
        fetch: async () => response({ transport: { sdp: 'answer-sdp' } }),
        readApiKey: () => 'test-key',
        transport,
        logError,
      });
      await repository.open({ instructions: 'listen' });
      const speaking = repository.speak('それでは失礼いたします。');
      await Promise.resolve();
      acceptLastSpeech(transport);
      const closing = repository.close();

      await jest.advanceTimersByTimeAsync(10000);
      await speaking;
      await closing;

      expect(logError).toHaveBeenCalled();
      expect(transport.closeCount).toBe(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it.each([
    [
      'a bare refusal',
      ['started', 'stopped'],
      'いいえ',
      SHORT_ANSWER_SETTLE_MS,
    ],
    [
      'a bare refusal with a full stop',
      ['started', 'stopped'],
      'いいえ。',
      SHORT_ANSWER_SETTLE_MS,
    ],
    ['no speech events', [], 'はい、録画して大丈夫です', TRANSCRIPT_SETTLE_MS],
    [
      'a recording refusal that is still going on',
      ['started', 'stopped'],
      'いいえ、録画は結構ですが',
      TRANSCRIPT_SETTLE_MS,
    ],
  ])(
    'waits the settle delay with %s',
    async (_name, speechEvents, delta, settleMs) => {
      jest.useFakeTimers();
      try {
        const transport = new FakeTransport();
        const repository = buildRepository(transport);
        await repository.open({ instructions: 'listen' });
        let reply: unknown;
        void repository
          .waitForConsentReply(30000)
          .then((value) => (reply = value));
        transport.handler?.({
          type: 'session.input_transcript.delta',
          delta,
        });
        for (const speechEvent of speechEvents)
          transport.handler?.({ type: `local.input_speech.${speechEvent}` });

        await jest.advanceTimersByTimeAsync(settleMs - 1);
        expect(reply).toBeUndefined();
        await jest.advanceTimersByTimeAsync(1);
        expect(reply).toBeDefined();
      } finally {
        jest.useRealTimers();
      }
    },
  );

  it('waits the full settle delay again when speech resumes after a bare refusal', async () => {
    jest.useFakeTimers();
    try {
      const transport = new FakeTransport();
      const repository = buildRepository(transport);
      await repository.open({ instructions: 'listen' });
      let reply: unknown;
      void repository
        .waitForConsentReply(30000)
        .then((value) => (reply = value));
      transport.handler?.({
        type: 'session.input_transcript.delta',
        delta: 'いいえ',
      });
      transport.handler?.({ type: 'local.input_speech.started' });
      transport.handler?.({ type: 'local.input_speech.stopped' });
      await jest.advanceTimersByTimeAsync(SHORT_ANSWER_SETTLE_MS / 2);
      transport.handler?.({ type: 'local.input_speech.started' });
      transport.handler?.({
        type: 'session.input_transcript.delta',
        delta: '、録画は結構ですが',
      });
      await jest.advanceTimersByTimeAsync(SHORT_ANSWER_SETTLE_MS);
      expect(reply).toBeUndefined();
      transport.handler?.({ type: 'local.input_speech.stopped' });
      await jest.advanceTimersByTimeAsync(TRANSCRIPT_SETTLE_MS - 1);
      expect(reply).toBeUndefined();
      await jest.advanceTimersByTimeAsync(1);
      expect(reply).toMatchObject({ utterance: 'いいえ、録画は結構ですが' });
    } finally {
      jest.useRealTimers();
    }
  });

  it('does not split an utterance on a transcript gap while the speaker is still audible', async () => {
    jest.useFakeTimers();
    try {
      const transport = new FakeTransport();
      const repository = buildRepository(transport);
      await repository.open({ instructions: 'listen' });
      const utterances: string[] = [];
      repository.listenForUtterances(({ utterance }) =>
        utterances.push(utterance),
      );
      transport.handler?.({ type: 'local.input_speech.started' });
      transport.handler?.({
        type: 'local.input_speech.started',
      });
      transport.handler?.({
        type: 'session.input_transcript.delta',
        delta: 'ファシリテーションボットさん',
      });
      await jest.advanceTimersByTimeAsync(TRANSCRIPT_SETTLE_MS + 500);
      expect(utterances).toEqual([]);
      transport.handler?.({
        type: 'session.input_transcript.delta',
        delta: '今日の議題を教えてください',
      });
      transport.handler?.({ type: 'local.input_speech.stopped' });
      await jest.advanceTimersByTimeAsync(TRANSCRIPT_SETTLE_MS);

      expect(utterances).toEqual([
        'ファシリテーションボットさん今日の議題を教えてください',
      ]);
    } finally {
      jest.useRealTimers();
    }
  });

  it('settles after MAX_ACTIVE_SPEECH_SETTLE_MS when the audio never turns silent', async () => {
    jest.useFakeTimers();
    try {
      const transport = new FakeTransport();
      const repository = buildRepository(transport);
      await repository.open({ instructions: 'listen' });
      const utterances: string[] = [];
      repository.listenForUtterances(({ utterance }) =>
        utterances.push(utterance),
      );
      transport.handler?.({ type: 'local.input_speech.started' });
      transport.handler?.({
        type: 'session.input_transcript.delta',
        delta: 'はい、録画して大丈夫です',
      });
      await jest.advanceTimersByTimeAsync(MAX_ACTIVE_SPEECH_SETTLE_MS - 1);
      expect(utterances).toEqual([]);
      await jest.advanceTimersByTimeAsync(1);
      expect(utterances).toHaveLength(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it('settles an agenda hand-off early and then speaks immediately', async () => {
    jest.useFakeTimers();
    try {
      const transport = new FakeTransport();
      const repository = buildRepository(transport);
      await repository.open({ instructions: 'listen' });
      const utterances: string[] = [];
      repository.listenForUtterances(({ utterance }) =>
        utterances.push(utterance),
      );
      transport.handler?.({ type: 'local.input_speech.started' });
      transport.handler?.({
        type: 'session.input_transcript.delta',
        delta: '次の議題に進みましょう',
      });
      transport.handler?.({ type: 'local.input_speech.stopped' });
      await jest.advanceTimersByTimeAsync(COMPLETE_ANSWER_SETTLE_MS);
      expect(utterances).toEqual(['次の議題に進みましょう']);

      void repository.speak('次の議題です。');
      await jest.advanceTimersByTimeAsync(0);

      expect(
        transport.events.filter(
          (event) => event.type === 'session.instructions.append',
        ),
      ).toHaveLength(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it('uses the shorter complete-answer delay only after stopped speech and a finished decisive sentence', async () => {
    jest.useFakeTimers();
    try {
      const transport = new FakeTransport();
      const repository = buildRepository(transport);
      await repository.open({ instructions: 'listen' });
      let reply: unknown;
      void repository
        .waitForConsentReply(30000)
        .then((value) => (reply = value));
      transport.handler?.({ type: 'local.input_speech.started' });
      transport.handler?.({
        type: 'session.input_transcript.delta',
        delta: '録画も文字起こしも結構です。',
      });
      transport.handler?.({ type: 'local.input_speech.stopped' });

      await jest.advanceTimersByTimeAsync(COMPLETE_ANSWER_SETTLE_MS - 1);
      expect(reply).toBeUndefined();
      await jest.advanceTimersByTimeAsync(1);
      expect(reply).toMatchObject({ reply: 'refused' });
    } finally {
      jest.useRealTimers();
    }
  });

  it('settles a clear recording refusal within the complete-answer delay', async () => {
    jest.useFakeTimers();
    try {
      const transport = new FakeTransport();
      const repository = buildRepository(transport);
      await repository.open({ instructions: 'listen' });
      let reply: unknown;
      void repository
        .waitForConsentReply(30000)
        .then((value) => (reply = value));
      transport.handler?.({ type: 'local.input_speech.started' });
      transport.handler?.({
        type: 'session.input_transcript.delta',
        delta: 'いいえ、録画は結構です。',
      });
      transport.handler?.({ type: 'local.input_speech.stopped' });

      await jest.advanceTimersByTimeAsync(COMPLETE_ANSWER_SETTLE_MS);

      expect(reply).toMatchObject({
        reply: 'refused',
        utterance: 'いいえ、録画は結構です。',
      });
    } finally {
      jest.useRealTimers();
    }
  });

  it.each([
    { delivery: 'always' as const, sent: 1 },
    { delivery: 'unless-participant-answers' as const, sent: 0 },
  ])(
    'sends speech with delivery $delivery while the participant talks: $sent time(s)',
    async ({ delivery, sent }) => {
      jest.useFakeTimers();
      try {
        const transport = new FakeTransport();
        const repository = buildRepository(transport);
        await repository.open({ instructions: 'listen' });
        transport.handler?.({ type: 'local.input_speech.started' });
        const sendEvent = jest.spyOn(transport, 'sendEvent');

        void repository.speak('承知いたしました。', delivery);
        await jest.advanceTimersByTimeAsync(0);

        expect(sendEvent).toHaveBeenCalledTimes(sent);
      } finally {
        jest.useRealTimers();
      }
    },
  );

  it('uses the complete-answer delay when the decisive transcript arrives after speech stopped', async () => {
    jest.useFakeTimers();
    try {
      const transport = new FakeTransport();
      const repository = buildRepository(transport);
      await repository.open({ instructions: 'listen' });
      let reply: unknown;
      void repository
        .waitForConsentReply(30000)
        .then((value) => (reply = value));
      transport.handler?.({ type: 'local.input_speech.started' });
      transport.handler?.({ type: 'local.input_speech.stopped' });
      await jest.advanceTimersByTimeAsync(700);
      transport.handler?.({
        type: 'session.input_transcript.delta',
        delta: '録画は結構です。',
      });

      await jest.advanceTimersByTimeAsync(COMPLETE_ANSWER_SETTLE_MS - 1);
      expect(reply).toBeUndefined();
      await jest.advanceTimersByTimeAsync(1);
      expect(reply).toMatchObject({ reply: 'refused' });
    } finally {
      jest.useRealTimers();
    }
  });

  it.each([
    '今日は晴れです。',
    'ファシリテーションボットさん、今日の議題を教えてください',
  ])(
    'sends a finished sentence or bot request after stopped speech without the long wait: %s',
    async (delta) => {
      jest.useFakeTimers();
      try {
        const transport = new FakeTransport();
        const repository = buildRepository(transport);
        await repository.open({ instructions: 'listen' });
        const utterances: string[] = [];
        repository.listenForUtterances(({ utterance }) =>
          utterances.push(utterance),
        );
        transport.handler?.({
          type: 'session.input_transcript.delta',
          delta,
        });
        transport.handler?.({ type: 'local.input_speech.stopped' });

        await jest.advanceTimersByTimeAsync(COMPLETE_ANSWER_SETTLE_MS);

        expect(utterances).toEqual([delta]);
      } finally {
        jest.useRealTimers();
      }
    },
  );

  it('cancels the pending instruction when speech starts before it is sent', async () => {
    jest.useFakeTimers();
    try {
      const transport = new FakeTransport();
      const repository = buildRepository(transport);
      await repository.open({ instructions: 'listen' });
      const utterances: string[] = [];
      repository.listenForUtterances(({ utterance }) =>
        utterances.push(utterance),
      );
      transport.handler?.({
        type: 'session.input_transcript.delta',
        delta: '今日は晴れです。',
      });
      transport.handler?.({ type: 'local.input_speech.stopped' });
      await jest.advanceTimersByTimeAsync(COMPLETE_ANSWER_SETTLE_MS - 1);
      transport.handler?.({ type: 'local.input_speech.started' });
      await jest.advanceTimersByTimeAsync(TRANSCRIPT_SETTLE_MS);

      expect(utterances).toEqual([]);
    } finally {
      jest.useRealTimers();
    }
  });

  it('waits at most 1.5 seconds after stopped speech for a cut-off sentence', async () => {
    jest.useFakeTimers();
    try {
      const transport = new FakeTransport();
      const repository = buildRepository(transport);
      await repository.open({ instructions: 'listen' });
      const utterances: string[] = [];
      repository.listenForUtterances(({ utterance }) =>
        utterances.push(utterance),
      );
      transport.handler?.({
        type: 'session.input_transcript.delta',
        delta: '今日は会議の',
      });
      transport.handler?.({ type: 'local.input_speech.stopped' });

      await jest.advanceTimersByTimeAsync(TRANSCRIPT_SETTLE_MS - 1);
      expect(utterances).toEqual([]);
      await jest.advanceTimersByTimeAsync(1);
      expect(utterances).toEqual(['今日は会議の']);
    } finally {
      jest.useRealTimers();
    }
  });

  it('does not start a bot reply while caller speech is still arriving', async () => {
    jest.useFakeTimers();
    try {
      const transport = new FakeTransport();
      const repository = buildRepository(transport);
      await repository.open({ instructions: 'listen' });
      transport.handler?.({ type: 'local.input_speech.started' });
      transport.handler?.({
        type: 'session.input_transcript.delta',
        delta: 'はい',
      });
      const speaking = repository.speak(
        'ありがとうございます。では開始させていただきます。',
      );
      await Promise.resolve();

      expect(
        transport.events.filter(
          (event) => event.type === 'session.instructions.append',
        ),
      ).toEqual([]);
      await jest.advanceTimersByTimeAsync(100);
      transport.handler?.({
        type: 'session.input_transcript.delta',
        delta: '、録画して大丈夫です',
      });
      expect(
        transport.events.filter(
          (event) => event.type === 'session.instructions.append',
        ),
      ).toEqual([]);

      await jest.advanceTimersByTimeAsync(TRANSCRIPT_SETTLE_MS);
      transport.handler?.({ type: 'local.input_speech.stopped' });
      await jest.advanceTimersByTimeAsync(COMPLETE_ANSWER_SETTLE_MS);
      acceptLastSpeech(transport);
      transport.handler?.({ type: 'local.output_speech.started' });
      transport.handler?.({ type: 'local.output_speech.stopped' });
      await jest.advanceTimersByTimeAsync(1500);
      await speaking;
      expect(
        transport.events.filter(
          (event) => event.type === 'session.instructions.append',
        ),
      ).toHaveLength(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it('sends a queued fixed sentence after a complete caller sentence settles', async () => {
    jest.useFakeTimers();
    try {
      const transport = new FakeTransport();
      const repository = buildRepository(transport);
      await repository.open({ instructions: 'listen' });
      const sentence = '資料を見せてください';

      transport.handler?.({ type: 'local.input_speech.started' });
      transport.handler?.({
        type: 'session.input_transcript.delta',
        delta: sentence,
      });
      const speaking = repository.speak('承知しました。');
      await Promise.resolve();

      const appended = () =>
        transport.events.filter(
          (event) => event.type === 'session.instructions.append',
        );
      expect(appended()).toEqual([]);

      transport.handler?.({ type: 'local.input_speech.stopped' });
      await jest.advanceTimersByTimeAsync(COMPLETE_ANSWER_SETTLE_MS - 1);
      expect(appended()).toEqual([]);
      await jest.advanceTimersByTimeAsync(1);
      expect(appended()).toHaveLength(1);

      acceptLastSpeech(transport);
      transport.handler?.({ type: 'local.output_speech.started' });
      transport.handler?.({ type: 'local.output_speech.stopped' });
      await jest.advanceTimersByTimeAsync(1500);
      await speaking;
    } finally {
      jest.useRealTimers();
    }
  });

  it('keeps a queued fixed sentence waiting after an incomplete caller sentence', async () => {
    jest.useFakeTimers();
    try {
      const transport = new FakeTransport();
      const repository = buildRepository(transport);
      await repository.open({ instructions: 'listen' });

      transport.handler?.({ type: 'local.input_speech.started' });
      transport.handler?.({
        type: 'session.input_transcript.delta',
        delta: '資料の',
      });
      const speaking = repository.speak('承知しました。');
      await Promise.resolve();
      transport.handler?.({ type: 'local.input_speech.stopped' });

      await jest.advanceTimersByTimeAsync(COMPLETE_ANSWER_SETTLE_MS);

      expect(
        transport.events.filter(
          (event) => event.type === 'session.instructions.append',
        ),
      ).toEqual([]);

      transport.handler?.({
        type: 'session.input_transcript.delta',
        delta: '見せてください',
      });
      await jest.advanceTimersByTimeAsync(COMPLETE_ANSWER_SETTLE_MS);
      acceptLastSpeech(transport);
      transport.handler?.({ type: 'local.output_speech.started' });
      transport.handler?.({ type: 'local.output_speech.stopped' });
      await jest.advanceTimersByTimeAsync(1500);
      await speaking;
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
    const speaking = repository.speak('質問です');
    acceptLastSpeech(transport);
    await Promise.resolve();
    transport.handler?.({ type: 'local.output_speech.started' });
    transport.handler?.({ type: 'local.output_speech.stopped' });
    await speaking;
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

  it('uses the exact-wording template for fixed sentences', async () => {
    const transport = new FakeTransport();
    const repository = buildRepository(transport);
    const sentence = 'ありがとうございます。では開始させていただきます。';
    await repository.open({ instructions: 'listen' });

    const speaking = repository.speak(sentence);
    await Promise.resolve();

    const appendedEvent = transport.events.find(
      (event) => event.type === 'session.instructions.append',
    );
    expect(appendedEvent).toEqual(
      expect.objectContaining({
        type: 'session.instructions.append',
        delegation_id: null,
        content: `Read the following exactly, without an introduction or explanation: <say>${sentence}</say>`,
      }),
    );
    expect(appendedEvent).not.toHaveProperty('text');
    acceptLastSpeech(transport);
    transport.handler?.({ type: 'local.output_speech.started' });
    transport.handler?.({ type: 'local.output_speech.stopped' });
    await speaking;
  });

  it.each([
    {
      code: 'invalid_request_error',
      message: "Missing required parameter: 'content'.",
    },
    {
      code: 'server_error',
      message: 'The voice service is temporarily unavailable.',
    },
  ])(
    'logs a voice API error with its $code and message instead of a silent empty answer',
    async ({ code, message }) => {
      const transport = new FakeTransport();
      const loggedLines: string[] = [];
      const repository = new OpenAiGptLiveVoiceAssistantSessionRepository({
        fetch: async () => response({ transport: { sdp: 'answer-sdp' } }),
        readApiKey: () => 'test-key',
        transport,
        logError: (line) => loggedLines.push(line),
      });

      await repository.open({ instructions: 'listen' });
      transport.handler?.({
        type: 'error',
        error: { code, message },
      });

      expect(loggedLines).toHaveLength(1);
      expect(loggedLines[0]).toContain(code);
      expect(loggedLines[0]).toContain(message);
    },
  );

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

describe('session request contract', () => {
  it('never sends speech eagerness and accepts instructions only', () => {
    const body = JSON.parse(
      buildLiveSessionRequestBody({ sdpOffer: 'offer', instructions: 'wait' }),
    ) as { session: Record<string, unknown> };
    expect(body.session).toEqual({
      model: 'gpt-live-1.2',
      instructions: 'wait',
      delegation: { type: 'client' },
      audio: { output: { voice: 'harema' } },
    });
    expect(body.session).not.toHaveProperty('speech_eagerness');
  });
});

describe('OpenAiGptLiveVoiceAssistantSessionRepository isClosed', () => {
  const sdpAnswer = (): Response =>
    response({ transport: { sdp: 'answer-sdp' } });

  const openRepository = async (
    fetch: () => Promise<Response> = async () => sdpAnswer(),
  ) => {
    const transport = new FakeTransport();
    const repository = new OpenAiGptLiveVoiceAssistantSessionRepository({
      fetch,
      readApiKey: () => 'test-key',
      transport,
      logError: jest.fn(),
    });
    await repository.open({ instructions: 'listen' });
    const closeByServer = async (): Promise<void> => {
      transport.handler?.({ type: 'session.closed' });
      await jest.advanceTimersByTimeAsync(10);
    };
    return { repository, closeByServer };
  };

  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('is false while the session is open and true after close', async () => {
    const { repository } = await openRepository();
    expect(repository.isClosed()).toBe(false);

    await repository.close();

    expect(repository.isClosed()).toBe(true);
  });

  it('is false while reconnecting and after the session reconnected', async () => {
    const releaseReconnect: { current: (() => void) | null } = {
      current: null,
    };
    let fetchCount = 0;
    const { repository, closeByServer } = await openRepository(async () => {
      fetchCount += 1;
      if (fetchCount > 1)
        await new Promise<void>((resolve) => {
          releaseReconnect.current = resolve;
        });
      return sdpAnswer();
    });

    await closeByServer();
    expect(fetchCount).toBe(2);
    expect(repository.isClosed()).toBe(false);

    releaseReconnect.current?.();
    await jest.advanceTimersByTimeAsync(10);
    expect(repository.isClosed()).toBe(false);
  });

  it('is true once the reconnect limit is reached', async () => {
    const { repository, closeByServer } = await openRepository();
    for (let closure = 0; closure < MAX_SESSION_RECONNECTS; closure += 1) {
      await closeByServer();
      expect(repository.isClosed()).toBe(false);
    }

    await closeByServer();

    expect(repository.isClosed()).toBe(true);
  });

  it('is true after a failed reconnect', async () => {
    let fetchCount = 0;
    const { repository, closeByServer } = await openRepository(async () => {
      fetchCount += 1;
      if (fetchCount > 1) throw new Error('network down');
      return sdpAnswer();
    });

    await closeByServer();

    expect(repository.isClosed()).toBe(true);
  });
});

type TimedConsentEvent = { atMs: number; event: Record<string, unknown> };

const consentStart = (atMs: number): TimedConsentEvent => ({
  atMs,
  event: { type: 'local.input_speech.started' },
});
const consentStop = (atMs: number): TimedConsentEvent => ({
  atMs,
  event: { type: 'local.input_speech.stopped' },
});
const consentDelta = (atMs: number, delta: string): TimedConsentEvent => ({
  atMs,
  event: { type: 'session.input_transcript.delta', delta },
});

const consentAnswerCases: {
  name: string;
  events: TimedConsentEvent[];
  utterance: string;
  finalStopMs: number;
}[] = [
  {
    name: 'accepts recording and transcription',
    events: [
      consentStart(0),
      consentStop(1000),
      consentDelta(1400, 'はい、録画も文字起こしも大丈夫です'),
    ],
    utterance: 'はい、録画も文字起こしも大丈夫です',
    finalStopMs: 1000,
  },
  {
    name: 'refuses recording only',
    events: [
      consentStart(0),
      consentStop(1000),
      consentDelta(1400, 'いいえ、録画は結構です'),
    ],
    utterance: 'いいえ、録画は結構です',
    finalStopMs: 1000,
  },
  {
    name: 'refuses recording and transcription',
    events: [
      consentStart(0),
      consentStop(1000),
      consentDelta(1400, 'いいえ、録画も文字起こしも結構です'),
    ],
    utterance: 'いいえ、録画も文字起こしも結構です',
    finalStopMs: 1000,
  },
  {
    name: 'accepts transcription after a pause',
    events: [
      consentStart(0),
      consentStop(500),
      consentDelta(600, 'はい、'),
      consentStart(700),
      consentStop(2400),
      consentDelta(2700, '文字起こしは大丈夫です'),
    ],
    utterance: 'はい、文字起こしは大丈夫です',
    finalStopMs: 2400,
  },
  {
    name: 'refuses transcription after a pause',
    events: [
      consentStart(0),
      consentStop(500),
      consentDelta(600, 'はい、'),
      consentStart(700),
      consentStop(1900),
      consentDelta(2100, '録画は結構です'),
    ],
    utterance: 'はい、録画は結構です',
    finalStopMs: 1900,
  },
  {
    name: 'refuses recording only with the transcript before the voice stop',
    events: [
      consentStart(0),
      consentDelta(900, 'いいえ、録画は結構です'),
      consentStop(1000),
    ],
    utterance: 'いいえ、録画は結構です',
    finalStopMs: 1000,
  },
  {
    name: 'accepts transcription after a pause with the transcript before the stop',
    events: [
      consentStart(0),
      consentStop(500),
      consentDelta(600, 'はい、'),
      consentStart(700),
      consentDelta(2300, '文字起こしは大丈夫です'),
      consentStop(2400),
    ],
    utterance: 'はい、文字起こしは大丈夫です',
    finalStopMs: 2400,
  },
  {
    name: 'accepts transcription with a transcript that arrives late',
    events: [
      consentStart(0),
      consentStop(1000),
      consentDelta(2000, '文字起こしは大丈夫です'),
    ],
    utterance: '文字起こしは大丈夫です',
    finalStopMs: 1000,
  },

  {
    name: 'refuses transcription only',
    events: [
      consentStart(0),
      consentStop(1000),
      consentDelta(1400, '文字起こしは結構です'),
    ],
    utterance: '文字起こしは結構です',
    finalStopMs: 1000,
  },
  {
    name: 'asks to stop recording',
    events: [
      consentStart(0),
      consentStop(1000),
      consentDelta(1400, '録画と文字起こしを止めてください'),
    ],
    utterance: '録画と文字起こしを止めてください',
    finalStopMs: 1000,
  },
];

const playConsentEvents = async (
  repository: OpenAiGptLiveVoiceAssistantSessionRepository,
  transport: FakeTransport,
  events: TimedConsentEvent[],
): Promise<{
  appendedAtMs: number[];
  replyAtMs: number | null;
  reply: unknown;
}> => {
  const start = Date.now();
  const appendedAtMs: number[] = [];
  const replyState: { at: number | null; reply: unknown } = {
    at: null,
    reply: undefined,
  };
  const sendEvent = transport.sendEvent;
  transport.sendEvent = (event: Record<string, unknown>): void => {
    if (event.type === 'session.instructions.append')
      appendedAtMs.push(Date.now() - start);
    sendEvent(event);
  };
  void repository.waitForConsentReply(30000).then((reply) => {
    replyState.reply = reply;
    replyState.at = Date.now() - start;
  });
  let elapsed = 0;
  let spoken = false;
  for (const step of events) {
    await jest.advanceTimersByTimeAsync(step.atMs - elapsed);
    elapsed = step.atMs;
    transport.handler?.(step.event);
    if (!spoken && step.event.type === 'session.input_transcript.delta') {
      spoken = true;
      void repository.speak('承知いたしました。');
      await Promise.resolve();
    }
  }
  await jest.advanceTimersByTimeAsync(5000 - elapsed);
  return {
    appendedAtMs,
    replyAtMs: replyState.at,
    reply: replyState.reply,
  };
};

describe('consent answer settle timing', () => {
  it.each(consentAnswerCases)(
    'replies within 3 seconds of the voice stop when the customer $name',
    async ({ events, utterance, finalStopMs }) => {
      jest.useFakeTimers();
      try {
        const transport = new FakeTransport();
        const repository = buildRepository(transport);
        await repository.open({ instructions: 'listen' });
        const result = await playConsentEvents(repository, transport, events);

        expect(result.reply).toMatchObject({ utterance });
        expect(result.replyAtMs).not.toBeNull();
        expect(result.replyAtMs).toBeGreaterThanOrEqual(finalStopMs);
        expect(result.appendedAtMs).toHaveLength(1);
        expect(result.appendedAtMs[0]).toBeGreaterThanOrEqual(finalStopMs);
        expect(result.appendedAtMs[0] - finalStopMs).toBeLessThanOrEqual(3000);
      } finally {
        jest.useRealTimers();
      }
    },
  );

  it('keeps the current wait when a recording-only refusal answers the transcription-only question', async () => {
    jest.useFakeTimers();
    try {
      const transport = new FakeTransport();
      const repository = buildRepository(transport);
      await repository.open({ instructions: 'listen' });
      let reply: unknown;
      void repository
        .waitForConsentReply(30000, 'transcription')
        .then((value) => (reply = value));
      transport.handler?.({ type: 'local.input_speech.started' });
      transport.handler?.({ type: 'local.input_speech.stopped' });
      await jest.advanceTimersByTimeAsync(700);
      transport.handler?.({
        type: 'session.input_transcript.delta',
        delta: '録画は結構です。',
      });

      await jest.advanceTimersByTimeAsync(TRANSCRIPT_SETTLE_MS - 1);
      expect(reply).toBeUndefined();
      await jest.advanceTimersByTimeAsync(1);
      expect(reply).not.toBeUndefined();
    } finally {
      jest.useRealTimers();
    }
  });

  it('keeps the current wait while the answer meaning is unclear', async () => {
    jest.useFakeTimers();
    try {
      const transport = new FakeTransport();
      const repository = buildRepository(transport);
      await repository.open({ instructions: 'listen' });
      const result = await playConsentEvents(repository, transport, [
        consentStart(0),
        consentStop(1000),
        consentDelta(1400, 'えっと、どうしようかな'),
      ]);

      expect(result.reply).toMatchObject({ reply: 'unclear' });
      expect(result.replyAtMs).toBe(1400 + TRANSCRIPT_SETTLE_MS);
      expect(result.appendedAtMs).toEqual([1400 + TRANSCRIPT_SETTLE_MS]);
    } finally {
      jest.useRealTimers();
    }
  });

  it('does not read a refusal prefix with a pause as the full answer', async () => {
    jest.useFakeTimers();
    try {
      const transport = new FakeTransport();
      const repository = buildRepository(transport);
      await repository.open({ instructions: 'listen' });
      const result = await playConsentEvents(repository, transport, [
        consentStart(0),
        consentStop(500),
        consentDelta(600, 'はい、'),
        consentStart(700),
        consentStop(1900),
        consentDelta(2100, '録画は結構です'),
      ]);

      expect(result.appendedAtMs[0]).toBeGreaterThanOrEqual(1900);
      expect(result.reply).toMatchObject({ utterance: 'はい、録画は結構です' });
    } finally {
      jest.useRealTimers();
    }
  });

  it('sends the stop reply within 0.5 seconds of the voice stop when the customer asks to stop during a recording', async () => {
    jest.useFakeTimers();
    try {
      const transport = new FakeTransport();
      const repository = buildRepository(transport);
      await repository.open({ instructions: 'listen' });
      const result = await playConsentEvents(repository, transport, [
        consentStart(0),
        consentDelta(900, '録画と文字起こしを止めてください'),
        consentStop(1000),
      ]);

      expect(result.reply).toMatchObject({
        utterance: '録画と文字起こしを止めてください',
      });
      expect(result.appendedAtMs).toHaveLength(1);
      expect(result.appendedAtMs[0]).toBeGreaterThanOrEqual(1000);
      expect(result.appendedAtMs[0] - 1000).toBeLessThanOrEqual(500);
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('isFastAnswer for a recording-only consent answer', () => {
  it.each(['録画してください', '録画OK', '録画お願いします', '録画OKです'])(
    'treats %s as a decided answer without waiting for a complete sentence',
    (transcript) => {
      expect(isFastAnswer(transcript, 'recording-and-transcription')).toBe(
        true,
      );
    },
  );

  it('does not treat an undecided fragment as a decided answer', () => {
    expect(isFastAnswer('録画', 'recording-and-transcription')).toBe(false);
  });
});
