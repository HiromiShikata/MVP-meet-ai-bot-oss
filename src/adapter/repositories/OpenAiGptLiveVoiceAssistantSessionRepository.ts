import { randomUUID } from 'node:crypto';
import { VoiceSpeech } from '../../domain/entities/VoiceSpeech';
import { VoiceConsentQuestion } from '../../domain/entities/VoiceConsentRecord';
import { classifyConsentAnswer } from '../../domain/usecases/VoiceConsentAnswerClassifyUseCase';
import { isAgendaHandOffRequest } from '../../domain/usecases/FacilitationRunUseCase';
import {
  isStopRecordingRequest,
  RECORDING_CONSENT_QUESTION,
  TRANSCRIPTION_CONSENT_QUESTION,
} from '../../domain/usecases/VoiceConsentSessionRunUseCase';
import {
  VoiceAssistantSessionRepository,
  VoiceConsentReplyEvent,
  VoiceUtterance,
  FacilitationSpeechDelivery,
  VoiceSpeechDelivery,
} from '../../domain/usecases/adapter-interfaces/VoiceAssistantSessionRepository';
import { GptLiveAudioTransport } from './GptLiveAudioTransport';
import {
  FACILITATOR_DEFAULT_VOICE,
  FacilitatorVoice,
} from '../../domain/entities/FacilitatorVoice';

export const OPENAI_LIVE_SESSIONS_URL =
  'https://api.openai.com/v1/live/sessions';
export const GPT_LIVE_MODEL = 'gpt-live-1.2';
export const TRANSCRIPT_SETTLE_MS = 1500;
const FACILITATION_SEND_POLL_MS = 50;

const isFacilitationDelivery = (
  delivery: VoiceSpeechDelivery,
): delivery is FacilitationSpeechDelivery =>
  delivery === 'facilitation-line' || delivery === 'facilitation-closing';
export const COMPLETE_ANSWER_SETTLE_MS = 300;
export const SHORT_ANSWER_SETTLE_MS = 500;
export const MAX_ACTIVE_SPEECH_SETTLE_MS = 5000;
export const MAX_SESSION_RECONNECTS = 3;
export const SPEECH_END_QUIET_MS = 1500;
export const SPEECH_START_TIMEOUT_MS = 10000;
export const SPEECH_END_TIMEOUT_MS = 30000;
export const PRECEDING_VOICE_TAIL_MAX_MS = 500;

const isCompleteSentence = (transcript: string): boolean =>
  /(?:です|ます|ません|ください|しょう)(?:。)?$/.test(transcript.trim());

const isRecordingOnlyApproval = (transcript: string): boolean => {
  const answer = classifyConsentAnswer(
    transcript,
    'recording-and-transcription',
  );
  return answer.recording === 'ok' && answer.transcription === 'unclear';
};

export const isFastAnswer = (
  transcript: string,
  awaitedConsentQuestion: VoiceConsentQuestion | null,
): boolean => {
  const trimmed = transcript.trim();
  if (
    awaitedConsentQuestion === 'recording-and-transcription' &&
    isRecordingOnlyApproval(trimmed)
  )
    return true;
  if (!isCompleteSentence(trimmed)) return false;
  if (isStopRecordingRequest(trimmed)) return true;
  if (awaitedConsentQuestion === null) return true;
  if (awaitedConsentQuestion === 'transcription')
    return (
      classifyConsentAnswer(trimmed, 'transcription').transcription !==
      'unclear'
    );
  const answer = classifyConsentAnswer(trimmed, 'recording-and-transcription');
  return answer.recording !== 'unclear' || answer.transcription !== 'unclear';
};

const isShortAnswer = (
  transcript: string,
  question: VoiceConsentQuestion,
): boolean => {
  const normalized = normalizeSpeechText(transcript);
  if (question === 'transcription')
    return /^(?:はい|ええ|うん|いいえ|いえ|いや)+$/.test(normalized);
  return (
    /^(?:はい|ええ|うん)+$/.test(normalized) ||
    /^(?:いいえ|いえ|いや)+$/.test(normalized)
  );
};

const mayDecideDuringSpeech = (
  transcript: string,
  question: VoiceConsentQuestion,
): boolean => {
  const answer = classifyConsentAnswer(transcript, question);
  return (
    answer.recording === 'refused' ||
    answer.transcription === 'refused' ||
    isStopRecordingRequest(transcript)
  );
};

const isBackchannel = (text: string): boolean =>
  /^(?:(?:はい|ええ|うん)[\s、。,.!?！？]*)+$/u.test(text);

const isBackchannelPrefix = (text: string): boolean =>
  /^(?:(?:はい|ええ|うん)[\s、。,.!?！？]*)*(?:は|え|う)$/u.test(text);

export const buildLiveSessionRequestBody = (input: {
  sdpOffer: string;
  instructions: string;
  voice?: FacilitatorVoice;
}): string =>
  JSON.stringify({
    session: {
      model: GPT_LIVE_MODEL,
      instructions: input.instructions,
      delegation: { type: 'client' },
      audio: {
        output: {
          voice: input.voice ?? FACILITATOR_DEFAULT_VOICE,
        },
      },
    },
    transport: { type: 'webrtc', sdp: input.sdpOffer },
  });

export const classifyConsentUtterance = (
  utterance: string,
): 'ok' | 'refused' | 'unclear' => {
  return classifyConsentAnswer(utterance, 'recording-and-transcription')
    .recording;
};

const normalizeSpeechText = (text: string): string =>
  text.replace(/[\p{P}\s]/gu, '');

const instructedSentenceStartIndex = (
  received: string,
  expected: string,
): number => {
  if (expected === '') return -1;
  const wholeSentenceStart = received.lastIndexOf(expected);
  if (wholeSentenceStart !== -1) return wholeSentenceStart;
  const openingStart = received.lastIndexOf(expected.slice(0, 4));
  let length = Math.min(received.length, expected.length);
  while (!received.endsWith(expected.slice(0, length))) length -= 1;
  if (length >= 4 || (length > 0 && openingStart === -1))
    return received.length - length;
  return openingStart;
};

const cutTranscriptToInstructedSentence = (
  transcript: string,
  instructedText: string,
): string => {
  const sentenceStart = instructedSentenceStartIndex(
    normalizeSpeechText(transcript),
    normalizeSpeechText(instructedText),
  );
  if (sentenceStart === -1) return '';
  let normalizedLength = 0;
  let sentence = '';
  for (const character of transcript) {
    const normalizedCharacter = normalizeSpeechText(character);
    if (
      sentence !== '' ||
      (normalizedLength === sentenceStart && normalizedCharacter !== '')
    )
      sentence += character;
    normalizedLength += normalizedCharacter.length;
  }
  return sentence;
};

type InstructedSpeechReport = {
  speechId: string;
  text: string;
  transcript: string;
  requestedAtMs: number;
  audibleStartedAtMs: number | null;
  completed: boolean;
};

const isConsentQuestionText = (text: string): boolean =>
  text.includes(RECORDING_CONSENT_QUESTION) ||
  text.includes(TRANSCRIPTION_CONSENT_QUESTION);

type VoiceSpeechRequest = {
  text: string;
  delivery: VoiceSpeechDelivery;
  resolve: () => void;
  reinstructed: boolean;
};

export class OpenAiGptLiveVoiceAssistantSessionRepository implements VoiceAssistantSessionRepository {
  private started: (() => void) | null = null;
  private ended: (() => void) | null = null;
  private closed = false;
  private openHandlerRegistered = false;
  private pendingReplies: VoiceConsentReplyEvent[] = [];
  private waitingReply: ((reply: VoiceConsentReplyEvent) => void) | null = null;
  private collecting = false;
  private handedOverReplyText: string | null = null;
  private consentReplyContinuation: VoiceConsentReplyEvent | null = null;
  private consentQuestionAwaitingVoice = false;
  private participantTurnBeforeConsentVoice = false;
  private consentQuestion: VoiceConsentQuestion = 'recording-and-transcription';
  private transcriptBuffer = '';
  private utteranceListener: ((event: VoiceUtterance) => void) | null = null;
  private speechActivityListener: (() => void) | null = null;
  private speechListener: ((speech: VoiceSpeech) => void) | null = null;
  private settleTimer: ReturnType<typeof setTimeout> | null = null;
  private botTranscriptBuffer = '';
  private botTranscriptSettleTimer: ReturnType<typeof setTimeout> | null = null;
  private callerSpeechSettleTimer: ReturnType<typeof setTimeout> | null = null;
  private callerSpeechSettled: (() => void) | null = null;
  private callerSpeechSettling: Promise<void> | null = null;
  private inputSpeechStartedAtMs: number | null = null;
  private outputSpeechStartedAtMs: number | null = null;
  private inputSpeechId: string | null = null;
  private outputSpeechId: string | null = null;
  private closePromise: Promise<void> | null = null;
  private sessionEnded = false;
  private closingRequested = false;
  private sessionInstructions = '';
  private sessionVoice: FacilitatorVoice | undefined;
  private reconnectCount = 0;
  private pendingSpeechText: string | null = null;
  private pendingSpeechVersion = 0;
  private outputSpeechVersion = 0;
  private outputTranscriptSettled: (() => void) | null = null;
  private inputSpeechActive = false;
  private closingInterrupted = false;
  private closingResumeTimer: ReturnType<typeof setTimeout> | null = null;
  private facilitationSendRetryTimer: ReturnType<typeof setTimeout> | null =
    null;
  private participantSpeechSinceReAsk: boolean | null = null;
  private inputSpeechStoppedAtMs: number | null = null;
  private lastInputTranscriptAtMs: number | null = null;
  private inputFrameSpeechId: string | null = null;
  private outputFrameSpeechId: string | null = null;
  private speechCompletion: (() => void) | null = null;
  private speechCompletionTimer: ReturnType<typeof setTimeout> | null = null;
  private speechCompletionWaiter: (() => void) | null = null;
  private speechAccepted = false;
  private speechStarted = false;
  private speechStopped = false;
  private speechAcceptanceEventId: string | null = null;
  private pendingSpeechTranscript = '';
  private speechQuietTimer: ReturnType<typeof setTimeout> | null = null;
  private exclusiveSpeech = false;
  private outputSpeechActiveAtAcceptance = false;
  private transcriptBeforeAcceptance = '';
  private instructedSpeechHeard = false;
  private speechRequest: VoiceSpeechRequest | null = null;
  private queuedSpeech: VoiceSpeechRequest[] = [];
  private lastTranscriptArrivedAfterSpeechStopped = false;
  private replySettledWithoutTranscriptCompletion = false;
  private outputSpeechStartedBeforeTranscript = false;
  private outputSpeechActive = false;
  private outputSpeechMuted = false;
  private outputSpeechMuteUtterance = false;
  private interruptedClosingTranscript = '';
  private outputSpeechFrameHeld = false;
  private lastExclusiveSpeechText: string | null = null;
  private exclusiveSpeechOutputOpen = false;
  private exclusiveInstructionTranscriptReported = false;
  private instructedSpeechReport: InstructedSpeechReport | null = null;
  constructor(
    readonly options: {
      fetch: typeof fetch;
      readApiKey: () => string | undefined;
      transport: GptLiveAudioTransport;
      logError: (message: string) => void;
      recordEvent?: (event: Record<string, unknown>) => void;
    },
  ) {}

  open = (input: {
    instructions: string;
    voice?: FacilitatorVoice;
  }): Promise<void> => {
    const opening = this.startSession(input);
    void opening.catch((error) =>
      this.options.logError(
        error instanceof Error ? error.message : String(error),
      ),
    );
    return opening;
  };

  private startSession = async (input: {
    instructions: string;
    voice?: FacilitatorVoice;
  }): Promise<void> => {
    this.sessionInstructions = input.instructions;
    this.sessionVoice = input.voice;
    this.closed = false;
    this.sessionEnded = false;
    const apiKey = this.options.readApiKey();
    if (!apiKey) throw new Error('OPENAI_API_KEY is missing');
    try {
      const sdpOffer = await this.options.transport.createSdpOffer();
      const response = await this.options.fetch(OPENAI_LIVE_SESSIONS_URL, {
        method: 'POST',
        signal: AbortSignal.timeout(15000),
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body: buildLiveSessionRequestBody({
          sdpOffer,
          instructions: input.instructions,
          voice: input.voice,
        }),
      });
      if (!response.ok)
        throw new Error(
          `OpenAI live session failed with status ${response.status}`,
        );
      const body = (await response.json()) as {
        transport?: { sdp?: unknown };
      };
      if (
        typeof body.transport?.sdp !== 'string' ||
        body.transport.sdp === ''
      ) {
        throw new Error('OpenAI live response missing transport.sdp');
      }
      this.listen();
      const started = new Promise<void>((resolve) => {
        this.started = resolve;
      });
      let timer: ReturnType<typeof setTimeout> | null = null;
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error('Live session startup timed out')),
          15000,
        );
      });
      try {
        await Promise.race([
          Promise.all([
            this.options.transport.applySdpAnswer(body.transport.sdp),
            started,
          ]),
          timeout,
        ]);
      } finally {
        if (timer !== null) clearTimeout(timer);
        this.started = null;
      }
    } catch (error) {
      this.closed = true;
      this.closePromise = this.options.transport.close();
      await this.closePromise;
      throw error;
    }
  };

  speak = (
    text: string,
    delivery: VoiceSpeechDelivery = 'always',
  ): Promise<void> =>
    new Promise<void>((resolve) => {
      this.handedOverReplyText = null;
      this.consentReplyContinuation = null;
      if (
        delivery === 'unless-participant-answers' &&
        this.participantSpokeSinceReAskStarted()
      ) {
        resolve();
        return;
      }
      this.queuedSpeech.push({
        text,
        delivery,
        resolve,
        reinstructed: false,
      });
      void this.startNextSpeech();
    });

  private startNextSpeech = async (): Promise<void> => {
    if (this.speechCompletion !== null || this.queuedSpeech.length === 0)
      return;
    const next = this.queuedSpeech[0];
    if (isFacilitationDelivery(next.delivery)) {
      if (!this.isFacilitationSendQuiet()) {
        this.scheduleFacilitationSendRetry();
        return;
      }
    } else if (this.callerSpeechSettling !== null)
      await this.waitForCallerSpeechToSettle();
    if (this.speechCompletion !== null) return;
    const request = this.queuedSpeech.shift();
    if (request === undefined) return;
    if (
      this.isSpeechDroppedByAnswer(request) ||
      (request.reinstructed && (this.closingRequested || !this.exclusiveSpeech))
    ) {
      request.resolve();
      void this.startNextSpeech();
      return;
    }
    this.completeInstructedSpeechReport();
    this.instructedSpeechReport = {
      speechId: randomUUID(),
      text: request.text,
      transcript: '',
      requestedAtMs: Date.now(),
      audibleStartedAtMs: null,
      completed: false,
    };
    this.speechRequest = request;
    if (isConsentQuestionText(request.text))
      this.consentQuestionAwaitingVoice = true;
    this.pendingSpeechText = request.text;
    this.instructedSpeechHeard = false;
    this.transcriptBeforeAcceptance = '';
    this.speechAccepted = false;
    this.speechStarted = false;
    this.speechStopped = false;
    this.pendingSpeechTranscript = '';
    this.exclusiveSpeechOutputOpen = false;
    this.exclusiveInstructionTranscriptReported = false;
    this.speechAcceptanceEventId = randomUUID();
    if (this.exclusiveSpeech)
      this.updateExclusiveSpeechMute('speech-requested');
    else this.releaseMutedOutputSpeech();
    this.pendingSpeechVersion += 1;
    this.outputTranscriptSettled = null;
    this.speechCompletion = request.resolve;
    this.speechListener?.({
      speechId: randomUUID(),
      speakerRole: 'bot',
      text: request.text,
      startedAtMs: Date.now(),
      completed: false,
      instructed: true,
    });
    if (isFacilitationDelivery(request.delivery))
      this.options.recordEvent?.({
        type: 'local.facilitation_speech.sent',
        delivery: request.delivery,
        text: request.text,
        sentAtMs: Date.now(),
      });
    this.options.transport.sendEvent({
      type: 'session.instructions.append',
      event_id: this.speechAcceptanceEventId,
      delegation_id: null,
      content: `Read the following exactly, without an introduction or explanation: <say>${request.text}</say>`,
    });
    this.recordTiming('local.instruction.sent');
    this.speechCompletionTimer = setTimeout(() => {
      if (this.speechCompletion === request.resolve) {
        this.options.logError('No local output speech event received.');
        this.finishSpeechCompletion();
      }
    }, SPEECH_START_TIMEOUT_MS);
  };

  private isFacilitationSendQuiet = (): boolean => !this.inputSpeechActive;

  private scheduleFacilitationSendRetry = (): void => {
    if (this.facilitationSendRetryTimer !== null) return;
    this.facilitationSendRetryTimer = setTimeout(() => {
      this.facilitationSendRetryTimer = null;
      void this.startNextSpeech();
    }, FACILITATION_SEND_POLL_MS);
  };

  private isSpeechDroppedByAnswer = (request: VoiceSpeechRequest): boolean =>
    request.delivery === 'unless-participant-answers' &&
    this.participantSpokeSinceReAskStarted();

  beginExclusiveSpeech = (): void => {
    this.exclusiveSpeech = true;
    this.exclusiveSpeechOutputOpen = false;
    this.updateExclusiveSpeechMute('exclusive-speech-started');
  };

  endExclusiveSpeech = (): void => {
    if (this.exclusiveSpeech) this.discardExclusiveSpeechTranscript();
    this.exclusiveSpeech = false;
    this.exclusiveSpeechOutputOpen = false;
    this.setOutputMuted(false, 'exclusive-speech-ended');
    this.outputSpeechFrameHeld = false;
  };

  appendInstructions = (text: string): void => {
    this.sessionInstructions = `${this.sessionInstructions}\n${text}`;
    this.options.transport.sendEvent({
      type: 'session.instructions.append',
      event_id: randomUUID(),
      delegation_id: null,
      content: text,
    });
  };

  startReAsk = (): void => {
    this.participantSpeechSinceReAsk = false;
  };

  participantSpokeSinceReAskStarted = (): boolean =>
    this.participantSpeechSinceReAsk === true || this.participantIsAnswering();

  hasConsentReplyContinuation = (): boolean =>
    this.participantIsAnswering() ||
    this.consentReplyContinuation !== null ||
    (this.settleTimer !== null && this.hasTextAfterHandedOverReply());

  private hasTextAfterHandedOverReply = (): boolean =>
    normalizeSpeechText(this.transcriptBuffer) !==
    (this.handedOverReplyText ?? '');

  private participantIsAnswering = (): boolean =>
    this.inputSpeechActive || this.pendingReplies.length > 0;

  waitForConsentReply = (
    timeoutMs: number,
    question: VoiceConsentQuestion = 'recording-and-transcription',
  ): Promise<VoiceConsentReplyEvent | null> =>
    new Promise((resolve) => {
      let settled = false;
      const finish = (value: VoiceConsentReplyEvent | null): void => {
        if (settled) return;
        settled = true;
        if (this.waitingReply === finish) this.waitingReply = null;
        clearTimeout(timer);
        resolve(value);
      };
      const timer = setTimeout(() => {
        if (this.settleTimer !== null) {
          this.waitingReply = finish;
          return;
        }
        finish(null);
      }, timeoutMs);
      const queued =
        this.consentReplyContinuation ?? this.pendingReplies.shift();
      this.consentReplyContinuation = null;
      if (
        this.handedOverReplyText !== null &&
        this.hasTextAfterHandedOverReply()
      )
        this.replySettledWithoutTranscriptCompletion = false;
      if (queued) {
        finish(queued);
        return;
      }
      this.handedOverReplyText = null;
      this.collecting = true;
      this.consentQuestion = question;
      this.waitingReply = finish;
    });
  billedSeconds = (): number => this.options.transport.billedSeconds();
  isClosed = (): boolean => this.closed;
  close = (): Promise<void> => {
    this.closingRequested = true;
    if (this.facilitationSendRetryTimer !== null) {
      clearTimeout(this.facilitationSendRetryTimer);
      this.facilitationSendRetryTimer = null;
    }
    if (this.closingResumeTimer !== null) {
      clearTimeout(this.closingResumeTimer);
      this.closingResumeTimer = null;
    }
    return (this.closePromise ??= this.shutdown());
  };

  private shutdown = async (): Promise<void> => {
    try {
      if (this.closed) return;
      this.listen();
      if (this.pendingSpeechText !== null) {
        await new Promise<void>((resolve) => {
          this.speechCompletionWaiter = resolve;
        });
      }
      await new Promise<void>((resolve) => {
        if (this.sessionEnded) {
          resolve();
          return;
        }
        const timer = setTimeout(resolve, 5000);
        this.ended = () => {
          clearTimeout(timer);
          resolve();
        };
        this.options.transport.sendEvent({
          type: 'session.close',
          event_id: randomUUID(),
        });
      });
    } finally {
      this.closed = true;
      this.ended = null;
      await this.options.transport.close();
    }
  };

  private listen = (): void => {
    if (this.openHandlerRegistered) return;
    this.openHandlerRegistered = true;
    this.options.transport.onEvent(this.handleEvent);
  };

  private handleEvent = (event: Record<string, unknown>): void => {
    this.options.recordEvent?.(event);
    if (event.type === 'session.started') this.started?.();
    if (event.type === 'error') {
      const error = event.error;
      if (typeof error === 'object' && error !== null) {
        const code = (error as { code?: unknown }).code;
        const message = (error as { message?: unknown }).message;
        const errorLine = `Voice API error: ${String(code)} ${String(message)}`
          .replace(/[\r\n]+/g, ' ')
          .trim();
        this.options.logError(errorLine);
      }
    }
    if (
      event.type === 'session.instructions.appended' &&
      event.client_event_id === this.speechAcceptanceEventId
    ) {
      this.recordTiming('local.instruction.accepted');
      this.speechAccepted = true;
      this.outputSpeechActiveAtAcceptance = this.outputSpeechActive;
      if (this.outputSpeechActiveAtAcceptance) {
        this.transcriptBeforeAcceptance = this.pendingSpeechTranscript;
        this.pendingSpeechTranscript = '';
      }
      const expected = this.pendingSpeechText?.replace(/[\p{P}\s]/gu, '');
      const received = this.pendingSpeechTranscript.replace(/[\p{P}\s]/gu, '');
      const firstFour = expected?.slice(0, 4);
      if (
        !this.outputSpeechActiveAtAcceptance &&
        expected !== undefined &&
        firstFour !== undefined &&
        firstFour !== '' &&
        received !== '' &&
        (expected.startsWith(received) || received.includes(firstFour))
      ) {
        this.markSpeechStarted(true);
      }
      this.updateExclusiveSpeechMute('instruction-accepted');
    }
    if (event.type === 'session.closed') {
      this.sessionEnded = true;
      this.ended?.();
      if (
        !this.closingRequested &&
        this.reconnectCount < MAX_SESSION_RECONNECTS
      ) {
        this.reconnectCount += 1;
        void this.reconnect();
      } else if (!this.closingRequested) {
        this.closed = true;
        this.options.logError('Live session reconnect limit reached.');
      } else this.closed = true;
      return;
    }
    if (this.closed) return;
    if (event.type === 'local.input_speech.started') {
      this.inputSpeechActive = true;
      if (
        this.speechRequest?.delivery === 'facilitation-closing' &&
        this.speechCompletion !== null &&
        !this.speechStopped
      )
        this.closingInterrupted = true;
      if (this.closingInterrupted)
        this.interruptedClosingTranscript = this.pendingSpeechTranscript;
      if (this.exclusiveSpeech && this.lastExclusiveSpeechText !== null)
        this.updateExclusiveSpeechMute('participant-speech-started');
      this.participantTurnBeforeConsentVoice =
        this.collecting && this.consentQuestionAwaitingVoice;
      if (this.participantSpeechSinceReAsk !== null)
        this.participantSpeechSinceReAsk = true;
      this.queuedSpeech = this.queuedSpeech.filter((queued) => {
        if (queued.delivery !== 'unless-participant-answers') return true;
        queued.resolve();
        return false;
      });
      this.inputSpeechStoppedAtMs = null;
      this.inputSpeechStartedAtMs = null;
      this.inputSpeechId = null;
      this.lastTranscriptArrivedAfterSpeechStopped = false;
      this.replySettledWithoutTranscriptCompletion = false;
      this.inputFrameSpeechId = randomUUID();
      this.speechListener?.({
        speechId: this.inputFrameSpeechId,
        speakerRole: 'participant',
        text: '',
        startedAtMs: Date.now(),
        completed: false,
      });
      if (this.callerSpeechSettleTimer !== null)
        this.armCallerSpeechSettleTimer(MAX_ACTIVE_SPEECH_SETTLE_MS);
      this.scheduleTranscriptSettle();
      return;
    }
    if (event.type === 'local.input_speech.stopped') {
      this.inputSpeechActive = false;
      this.inputSpeechStoppedAtMs = Date.now();
      if (this.inputFrameSpeechId !== null) {
        this.speechListener?.({
          speechId: this.inputFrameSpeechId,
          speakerRole: 'participant',
          text: '',
          startedAtMs: this.inputSpeechStoppedAtMs,
          completed: true,
        });
        this.inputFrameSpeechId = null;
      }
      this.scheduleTranscriptSettle();
      if (this.callerSpeechSettleTimer !== null && this.transcriptBuffer !== '')
        this.resetCallerSpeechSettleTimer();
      return;
    }
    if (event.type === 'local.output_speech.started') {
      this.outputSpeechActive = true;
      this.outputSpeechStartedAtMs = Date.now();
      if (
        this.speechRequest !== null &&
        isConsentQuestionText(this.speechRequest.text)
      )
        this.consentQuestionAwaitingVoice = false;
      this.startInstructedSpeechAudibleVoice();
      if (this.speechStarted) {
        this.speechStopped = false;
        if (this.speechQuietTimer !== null) {
          clearTimeout(this.speechQuietTimer);
          this.speechQuietTimer = null;
        }
      }
      const mutedBeforeStart = this.outputSpeechMuted;
      if (this.botTranscriptBuffer === '')
        this.outputSpeechStartedBeforeTranscript = true;
      const heldByMute =
        mutedBeforeStart ||
        this.outputSpeechMuted ||
        this.outputSpeechFrameHeld;
      if (heldByMute) this.outputSpeechFrameHeld = true;
      if (
        this.speechAccepted &&
        !this.instructedSpeechHeard &&
        (this.pendingSpeechTranscript === '' ||
          this.isPendingSpeechTranscriptConsistent())
      )
        this.markSpeechStarted(true);
      this.updateExclusiveSpeechMute('output-speech-started');
      if (
        heldByMute &&
        !this.outputSpeechMuted &&
        !isBackchannelPrefix(this.botTranscriptBuffer)
      )
        this.releaseOutputSpeechFrame();
      if (heldByMute) return;
      if (isBackchannelPrefix(this.botTranscriptBuffer)) return;
      this.outputFrameSpeechId = randomUUID();
      this.speechListener?.({
        speechId: this.outputFrameSpeechId,
        speakerRole: 'bot',
        text: '',
        startedAtMs: Date.now(),
        completed: false,
      });
      return;
    }
    if (event.type === 'local.output_speech.stopped') {
      const muted = this.outputSpeechMuted;
      const mutedUtterance = this.outputSpeechMuteUtterance;
      this.outputSpeechActive = false;
      this.dropPrecedingVoiceTail();
      this.settleVoiceActiveAtAcceptance();
      this.outputSpeechStartedBeforeTranscript = false;
      this.outputSpeechMuteUtterance = false;
      if (muted || mutedUtterance) {
        this.releaseMutedOutputSpeech();
        this.outputSpeechFrameHeld = false;
        if (this.speechStarted) this.markSpeechStopped();
        return;
      }
      if (this.outputSpeechFrameHeld && this.botTranscriptBuffer !== '') {
        this.releaseOutputSpeechFrame();
      }
      if (this.outputFrameSpeechId !== null) {
        this.speechListener?.({
          speechId: this.outputFrameSpeechId,
          speakerRole: 'bot',
          text: '',
          startedAtMs: Date.now(),
          completed: true,
        });
        this.outputFrameSpeechId = null;
      }
      if (this.speechStarted) this.markSpeechStopped();
      if (this.closingInterrupted) {
        if (this.closingResumeTimer !== null) {
          clearTimeout(this.closingResumeTimer);
          this.closingResumeTimer = null;
        }
        this.repeatInterruptedClosing();
      }
      return;
    }
    if (event.type === 'session.input_transcript.delta') {
      this.speechActivityListener?.();
      if (this.inputSpeechStartedAtMs === null)
        this.inputSpeechStartedAtMs = Date.now();
      if (this.inputSpeechId === null) this.inputSpeechId = randomUUID();
      this.lastInputTranscriptAtMs = Date.now();
      this.lastTranscriptArrivedAfterSpeechStopped =
        this.inputSpeechStoppedAtMs !== null;
      this.resetCallerSpeechSettleTimer();
    }
    if (
      event.type === 'session.output_transcript.delta' &&
      typeof event.delta === 'string'
    ) {
      if (this.pendingSpeechText !== null)
        this.pendingSpeechTranscript += event.delta;
      if (
        this.speechAccepted &&
        !this.instructedSpeechHeard &&
        normalizeSpeechText(event.delta) !== '' &&
        this.isPendingSpeechTranscriptConsistent() &&
        (!this.outputSpeechActiveAtAcceptance ||
          this.pendingSpeechTranscriptShowsSentence())
      )
        this.markSpeechStarted(true);
      if (
        this.exclusiveSpeech &&
        this.exclusiveSpeechOutputOpen &&
        this.pendingSpeechText !== null &&
        !this.isPendingSpeechTranscriptConsistent() &&
        this.sentenceStartAtEndOf(this.pendingSpeechTranscript) === ''
      ) {
        this.exclusiveSpeechOutputOpen = false;
        this.instructedSpeechHeard =
          this.pendingSpeechTranscriptShowsSentence();
      }
      this.updateExclusiveSpeechMute('output-transcript-received');
      if (this.exclusiveSpeech)
        this.appendInstructedSpeechTranscript(event.delta);
      if (this.botTranscriptBuffer === '') {
        this.outputSpeechStartedBeforeTranscript = this.outputSpeechActive;
        this.outputSpeechMuteUtterance = false;
      }
      if (
        this.exclusiveSpeech &&
        !this.exclusiveSpeechOutputOpen &&
        this.pendingSpeechText === null &&
        this.exclusiveInstructionTranscriptReported
      )
        return;
      const hadOutputSpeech = this.outputSpeechStartedBeforeTranscript;
      if (this.outputSpeechStartedAtMs === null)
        this.outputSpeechStartedAtMs = Date.now();
      this.botTranscriptBuffer += event.delta;
      if (this.speechStopped && this.isPendingSentenceTranscript())
        this.resetSpeechQuietTimer();
      const receivedPendingSentence = this.isPendingSentenceTranscript();
      if (
        this.exclusiveSpeech &&
        this.pendingSpeechText === null &&
        this.lastExclusiveSpeechText !== null &&
        !this.isTranscriptConsistentWith(this.lastExclusiveSpeechText)
      )
        this.updateExclusiveSpeechMute('unrelated-output-received');
      const backchannel = isBackchannel(this.botTranscriptBuffer);
      const backchannelPrefix = isBackchannelPrefix(this.botTranscriptBuffer);
      if (!hadOutputSpeech && this.pendingSpeechText === null && backchannel) {
        if (!this.outputSpeechMuted) {
          this.outputSpeechMuteUtterance = true;
          this.setOutputMuted(true, 'backchannel-muted');
        }
      }
      const suppressOutput =
        !hadOutputSpeech && (backchannel || backchannelPrefix);
      if (hadOutputSpeech || (!backchannel && !backchannelPrefix)) {
        if (this.outputSpeechMuted && !this.exclusiveSpeech)
          this.releaseMutedOutputSpeech();
        if (!backchannel && !backchannelPrefix)
          this.outputSpeechMuteUtterance = false;
        if (this.outputSpeechFrameHeld && !this.outputSpeechMuted)
          this.releaseOutputSpeechFrame();
      } else {
        this.outputSpeechFrameHeld = true;
      }
      if (this.outputSpeechId === null) {
        this.outputSpeechId = randomUUID();
        this.outputSpeechVersion = this.pendingSpeechVersion;
      }
      if (
        !suppressOutput &&
        (!this.outputSpeechMuted || receivedPendingSentence)
      ) {
        if (this.pendingSpeechText !== null && receivedPendingSentence)
          this.exclusiveInstructionTranscriptReported = true;
        if (!this.exclusiveSpeech)
          this.speechListener?.({
            speechId: this.outputSpeechId,
            speakerRole: 'bot',
            text: this.botTranscriptBuffer,
            startedAtMs: this.outputSpeechStartedAtMs,
            completed: false,
          });
      }
      if (this.botTranscriptSettleTimer !== null)
        clearTimeout(this.botTranscriptSettleTimer);
      this.botTranscriptSettleTimer = setTimeout(() => {
        const text = this.botTranscriptBuffer;
        const pendingSentence = this.isPendingSentenceTranscript();
        this.botTranscriptBuffer = '';
        this.botTranscriptSettleTimer = null;
        if (text !== '') {
          if (isBackchannel(text) && !this.exclusiveSpeech)
            this.releaseMutedOutputSpeech();
          else {
            this.outputSpeechMuteUtterance = false;
            if (this.outputSpeechFrameHeld && !this.outputSpeechMuted)
              this.releaseOutputSpeechFrame();
            if (this.exclusiveSpeech) {
              if (
                this.speechCompletion === null ||
                this.isInstructedSpeechTranscriptWhole()
              )
                this.completeInstructedSpeechReport();
            } else if (!this.outputSpeechMuted || pendingSentence)
              this.speechListener?.({
                speechId: this.outputSpeechId ?? randomUUID(),
                speakerRole: 'bot',
                text,
                startedAtMs: this.outputSpeechStartedAtMs ?? Date.now(),
                completed: true,
              });
          }
          this.outputSpeechStartedAtMs = null;
          this.outputSpeechId = null;
          this.outputSpeechFrameHeld = false;
          if (!this.outputSpeechActive) this.outputSpeechMuteUtterance = false;
          if (
            this.outputSpeechVersion === this.pendingSpeechVersion &&
            (this.speechCompletion === null || this.speechStarted)
          ) {
            this.pendingSpeechText = null;
            this.lastExclusiveSpeechText = null;
            this.outputTranscriptSettled?.();
            this.outputTranscriptSettled = null;
          }
        }
      }, TRANSCRIPT_SETTLE_MS);
    }
    if (
      event.type === 'session.input_transcript.delta' &&
      typeof event.delta === 'string'
    ) {
      this.transcriptBuffer += event.delta;
      this.speechListener?.({
        speechId: this.inputSpeechId ?? randomUUID(),
        speakerRole: 'participant',
        text: this.transcriptBuffer,
        startedAtMs: this.inputSpeechStartedAtMs ?? Date.now(),
        completed: false,
      });
      this.clearSettleTimer();
      this.scheduleTranscriptSettle();
    }
  };

  private finishSpeechCompletion = (): void => {
    if (this.speechCompletionTimer !== null) {
      clearTimeout(this.speechCompletionTimer);
      this.speechCompletionTimer = null;
    }
    if (this.closingInterrupted) {
      this.repeatInterruptedClosing();
      return;
    }
    if (this.reinstructUnheardSpeech()) return;
    const completion = this.speechCompletion;
    if (this.exclusiveSpeech) {
      this.lastExclusiveSpeechText = this.pendingSpeechText;
      this.outputFrameSpeechId = null;
      this.exclusiveSpeechOutputOpen = false;
    }
    if (this.botTranscriptSettleTimer === null)
      this.completeInstructedSpeechReport();
    this.speechCompletion = null;
    completion?.();
    this.pendingSpeechText = null;
    if (this.exclusiveSpeech)
      this.updateExclusiveSpeechMute('speech-completed');
    this.speechCompletionWaiter?.();
    this.speechCompletionWaiter = null;
    void this.startNextSpeech();
  };

  private startInstructedSpeechAudibleVoice = (): void => {
    if (this.instructedSpeechReport === null || !this.instructedSpeechHeard)
      return;
    this.instructedSpeechReport.audibleStartedAtMs ??= Date.now();
  };

  private dropPrecedingVoiceTail = (): void => {
    const report = this.instructedSpeechReport;
    if (report === null || report.audibleStartedAtMs === null) return;
    if (Date.now() - report.audibleStartedAtMs < PRECEDING_VOICE_TAIL_MAX_MS)
      report.audibleStartedAtMs = null;
  };

  private isInstructedSpeechTranscriptWhole = (): boolean =>
    this.instructedSpeechReport !== null &&
    normalizeSpeechText(this.instructedSpeechReport.transcript).includes(
      normalizeSpeechText(this.instructedSpeechReport.text),
    );

  private appendInstructedSpeechTranscript = (delta: string): void => {
    const report = this.instructedSpeechReport;
    if (report === null || report.completed) return;
    const transcript = report.transcript + delta;
    if (this.instructedSpeechHeard && !this.exclusiveSpeechOutputOpen) {
      const sentence = normalizeSpeechText(
        cutTranscriptToInstructedSentence(transcript, report.text),
      );
      if (
        this.isInstructedSpeechTranscriptWhole() ||
        !normalizeSpeechText(report.text).startsWith(sentence)
      )
        return;
    }
    report.transcript = transcript;
    this.emitInstructedSpeechReport(false);
  };

  private completeInstructedSpeechReport = (): void => {
    this.emitInstructedSpeechReport(true);
  };

  private emitInstructedSpeechReport = (completed: boolean): void => {
    const report = this.instructedSpeechReport;
    if (
      !this.exclusiveSpeech ||
      !this.instructedSpeechHeard ||
      report === null ||
      report.completed
    )
      return;
    const text = cutTranscriptToInstructedSentence(
      report.transcript,
      report.text,
    );
    if (text === '') return;
    report.completed = completed;
    this.speechListener?.({
      speechId: report.speechId,
      speakerRole: 'bot',
      text,
      startedAtMs:
        report.audibleStartedAtMs ??
        this.outputSpeechStartedAtMs ??
        report.requestedAtMs,
      completed,
    });
  };

  private discardExclusiveSpeechTranscript = (): void => {
    this.completeInstructedSpeechReport();
    this.instructedSpeechReport = null;
    if (this.pendingSpeechText !== null) return;
    if (this.botTranscriptSettleTimer !== null)
      clearTimeout(this.botTranscriptSettleTimer);
    this.botTranscriptSettleTimer = null;
    this.botTranscriptBuffer = '';
    this.outputSpeechStartedAtMs = null;
    this.outputSpeechId = null;
  };

  private repeatInterruptedClosing = (): void => {
    const request = this.speechRequest;
    const completion = this.speechCompletion;
    this.speechCompletion = null;
    this.pendingSpeechText = null;
    if (request === null || this.closed) {
      this.closingInterrupted = false;
      completion?.();
      return;
    }
    const resumeAtMs = (this.inputSpeechStoppedAtMs ?? Date.now()) + 2000;
    if (
      this.inputSpeechActive ||
      this.outputSpeechActive ||
      this.botTranscriptSettleTimer !== null ||
      Date.now() < resumeAtMs
    ) {
      this.closingResumeTimer ??= setTimeout(
        () => {
          this.closingResumeTimer = null;
          this.repeatInterruptedClosing();
        },
        Date.now() < resumeAtMs ? resumeAtMs - Date.now() : 50,
      );
      return;
    }
    const resumedText = this.resumedClosingText(request.text);
    this.closingInterrupted = false;
    this.queuedSpeech.unshift({
      ...request,
      text: resumedText,
      reinstructed: false,
    });
    void this.startNextSpeech();
  };

  private resumedClosingText = (requestedText: string): string => {
    const transcript =
      this.interruptedClosingTranscript ||
      this.instructedSpeechReport?.transcript ||
      '';
    if (transcript === '') return requestedText;
    const sentencePattern = /.*?(?:[。．！？!?]|$)/gu;
    let transcriptPosition = 0;
    for (const sentence of requestedText.matchAll(sentencePattern)) {
      const sentenceText = sentence[0];
      if (sentenceText === '') break;
      const normalizedSentence = normalizeSpeechText(sentenceText);
      const normalizedTranscript =
        normalizeSpeechText(transcript).slice(transcriptPosition);
      if (!normalizedTranscript.includes(normalizedSentence))
        return requestedText.slice(sentence.index ?? 0);
      transcriptPosition += normalizedSentence.length;
    }
    return requestedText;
  };

  private reinstructUnheardSpeech = (): boolean => {
    const request = this.speechRequest;
    if (
      request === null ||
      !this.exclusiveSpeech ||
      !this.speechAccepted ||
      this.instructedSpeechHeard ||
      this.closingRequested ||
      this.isSpeechDroppedByAnswer(request)
    )
      return false;
    this.options.recordEvent?.({
      type: 'local.instructed_speech.unheard',
      reinstructed: !request.reinstructed,
    });
    if (request.reinstructed) return false;
    this.speechCompletion = null;
    this.pendingSpeechText = null;
    this.queuedSpeech.unshift({ ...request, reinstructed: true });
    void this.startNextSpeech();
    return true;
  };

  private settleVoiceActiveAtAcceptance = (): void => {
    if (!this.speechAccepted || !this.outputSpeechActiveAtAcceptance) return;
    this.outputSpeechActiveAtAcceptance = false;
    this.pendingSpeechTranscript = this.sentenceStartAtEndOf(
      this.transcriptBeforeAcceptance + this.pendingSpeechTranscript,
    );
    if (
      this.pendingSpeechText !== null &&
      this.pendingSpeechTranscript ===
        normalizeSpeechText(this.pendingSpeechText)
    )
      this.markSpeechStarted(false);
  };

  private sentenceStartAtEndOf = (transcript: string): string => {
    const received = normalizeSpeechText(transcript);
    const expected = normalizeSpeechText(this.pendingSpeechText ?? '');
    let length = Math.min(received.length, expected.length);
    while (!received.endsWith(expected.slice(0, length))) length -= 1;
    return expected.slice(0, length);
  };

  private pendingSpeechTranscriptShowsSentence = (): boolean => {
    const sentenceStart = normalizeSpeechText(
      this.pendingSpeechText ?? '',
    ).slice(0, 4);
    return (
      sentenceStart !== '' &&
      normalizeSpeechText(this.pendingSpeechTranscript).includes(sentenceStart)
    );
  };

  private markSpeechStarted = (allowOutputUnmute: boolean): void => {
    if (!this.speechAccepted) return;
    this.outputSpeechActiveAtAcceptance = false;
    if (!this.speechStarted) this.startSpeechEndTimeout();
    if (
      this.exclusiveSpeech &&
      allowOutputUnmute &&
      !this.instructedSpeechHeard
    ) {
      this.instructedSpeechHeard = true;
      if (this.outputSpeechActive) this.startInstructedSpeechAudibleVoice();
      this.exclusiveSpeechOutputOpen = true;
      this.updateExclusiveSpeechMute('instructed-speech-started');
      this.releaseOutputSpeechFrame();
    }
  };

  private startSpeechEndTimeout = (): void => {
    this.speechStarted = true;
    if (this.speechCompletionTimer !== null)
      clearTimeout(this.speechCompletionTimer);
    this.speechCompletionTimer = setTimeout(() => {
      if (this.speechCompletion !== null) {
        this.options.logError('Output speech did not stop before the timeout.');
        this.finishSpeechCompletion();
      }
    }, SPEECH_END_TIMEOUT_MS);
  };

  private markSpeechStopped = (): void => {
    if (!this.speechStarted) return;
    this.speechStopped = true;
    if (this.speechQuietTimer !== null) clearTimeout(this.speechQuietTimer);
    this.speechQuietTimer = setTimeout(() => {
      this.speechQuietTimer = null;
      if (this.speechStopped && this.speechCompletion !== null)
        this.finishSpeechCompletion();
    }, SPEECH_END_QUIET_MS);
  };

  private resetSpeechQuietTimer = (): void => {
    if (this.speechQuietTimer !== null) clearTimeout(this.speechQuietTimer);
    this.speechQuietTimer = setTimeout(() => {
      this.speechQuietTimer = null;
      if (this.speechStopped && this.speechCompletion !== null)
        this.finishSpeechCompletion();
    }, SPEECH_END_QUIET_MS);
  };

  private isPendingSentenceTranscript = (): boolean => {
    const expected = this.pendingSpeechText ?? this.lastExclusiveSpeechText;
    if (expected === null) return false;
    const received = this.botTranscriptBuffer.replace(/[\p{P}\s]/gu, '');
    const firstFour = expected.replace(/[\p{P}\s]/gu, '').slice(0, 4);
    return firstFour !== '' && received.startsWith(firstFour);
  };

  private releaseMutedOutputSpeech = (): void => {
    if (!this.outputSpeechMuted) return;
    if (this.exclusiveSpeech) return;
    this.setOutputMuted(false, 'ordinary-output-restored');
  };

  private setOutputMuted = (muted: boolean, reason: string): void => {
    if (this.outputSpeechMuted === muted) return;
    this.outputSpeechMuted = muted;
    this.options.transport.setOutputMuted(muted);
    this.options.recordEvent?.({
      type: 'local.output_mute.changed',
      muted,
      reason,
    });
  };

  private isTranscriptConsistentWith = (expected: string): boolean => {
    const received = this.botTranscriptBuffer.replace(/[\p{P}\s]/gu, '');
    const normalizedExpected = expected.replace(/[\p{P}\s]/gu, '');
    return (
      received !== '' &&
      (normalizedExpected.startsWith(received) ||
        received.includes(normalizedExpected.slice(0, 4)))
    );
  };

  private isPendingSpeechTranscriptConsistent = (): boolean => {
    const received = this.pendingSpeechTranscript.replace(/[\p{P}\s]/gu, '');
    const expected = this.pendingSpeechText?.replace(/[\p{P}\s]/gu, '');
    if (expected === undefined || received === '') return false;
    if (expected.startsWith(received)) return true;
    const firstFour = expected.slice(0, 4);
    const sentenceStart = received.lastIndexOf(firstFour);
    if (sentenceStart === -1) return false;
    const sentenceTranscript = received.slice(sentenceStart);
    return (
      expected.startsWith(sentenceTranscript) ||
      sentenceTranscript.startsWith(expected)
    );
  };

  private updateExclusiveSpeechMute = (reason: string): void => {
    if (!this.exclusiveSpeech) return;
    this.setOutputMuted(!this.exclusiveSpeechOutputOpen, reason);
  };

  private releaseOutputSpeechFrame = (): void => {
    if (!this.outputSpeechFrameHeld) return;
    this.outputSpeechFrameHeld = false;
    this.outputFrameSpeechId = randomUUID();
    this.speechListener?.({
      speechId: this.outputFrameSpeechId,
      speakerRole: 'bot',
      text: '',
      startedAtMs: this.outputSpeechStartedAtMs ?? Date.now(),
      completed: false,
    });
  };

  private awaitedConsentQuestion = (): VoiceConsentQuestion | null =>
    this.collecting ? this.consentQuestion : null;

  private answerSettleMs = (): number => {
    const awaitedQuestion = this.awaitedConsentQuestion();
    if (isFastAnswer(this.transcriptBuffer, awaitedQuestion))
      return COMPLETE_ANSWER_SETTLE_MS;
    return awaitedQuestion !== null &&
      isShortAnswer(this.transcriptBuffer, awaitedQuestion)
      ? SHORT_ANSWER_SETTLE_MS
      : TRANSCRIPT_SETTLE_MS;
  };

  private recordTiming = (type: string): void =>
    this.options.recordEvent?.({ type, atMs: Date.now() });

  private handOverConsentReply = (reply: VoiceConsentReplyEvent): void => {
    this.recordTiming('local.consent_reply.settled');
    this.handedOverReplyText = normalizeSpeechText(this.transcriptBuffer);
    this.deliverConsentReply(reply);
  };

  private deliverConsentReply = (reply: VoiceConsentReplyEvent): void => {
    if (this.waitingReply) {
      const waiter = this.waitingReply;
      this.waitingReply = null;
      waiter(reply);
    } else this.pendingReplies.push(reply);
  };

  private keepConsentReplyContinuation = (
    reply: VoiceConsentReplyEvent,
  ): void => {
    const earlier = this.consentReplyContinuation;
    this.consentReplyContinuation =
      earlier === null
        ? reply
        : { ...reply, utterance: `${earlier.utterance}、${reply.utterance}` };
  };

  private scheduleTranscriptSettle = (): void => {
    if (this.transcriptBuffer === '') return;
    this.clearSettleTimer();
    let delay = TRANSCRIPT_SETTLE_MS;
    if (this.inputSpeechActive) {
      if (
        this.collecting &&
        !mayDecideDuringSpeech(this.transcriptBuffer, this.consentQuestion)
      )
        return;
      delay = MAX_ACTIVE_SPEECH_SETTLE_MS;
    } else if (
      this.inputSpeechStoppedAtMs !== null &&
      isAgendaHandOffRequest(this.transcriptBuffer)
    )
      delay = 0;
    else if (
      this.inputSpeechStoppedAtMs !== null &&
      this.answerSettleMs() < TRANSCRIPT_SETTLE_MS &&
      this.lastInputTranscriptAtMs !== null
    ) {
      const elapsed =
        Date.now() -
        Math.max(this.lastInputTranscriptAtMs, this.inputSpeechStoppedAtMs);
      delay = Math.max(0, this.answerSettleMs() - elapsed);
    }
    this.settleTimer = setTimeout(() => this.settleTranscriptReply(), delay);
  };

  private settleCallerSpeechNow = (): void => {
    if (this.callerSpeechSettleTimer !== null)
      clearTimeout(this.callerSpeechSettleTimer);
    this.callerSpeechSettleTimer = null;
    const settled = this.callerSpeechSettled;
    this.callerSpeechSettled = null;
    this.callerSpeechSettling = null;
    settled?.();
  };

  private reconnect = async (): Promise<void> => {
    const pendingSpeech = this.pendingSpeechText;
    await this.options.transport.close();
    if (this.closePromise !== null) return;
    try {
      await this.startSession({
        instructions: this.sessionInstructions,
        voice: this.sessionVoice,
      });
      if (pendingSpeech !== null) {
        this.speechAcceptanceEventId = randomUUID();
        this.options.transport.sendEvent({
          type: 'session.instructions.append',
          event_id: this.speechAcceptanceEventId,
          delegation_id: null,
          content: `Read the following exactly, without an introduction or explanation: <say>${pendingSpeech}</say>`,
        });
      }
    } catch (error) {
      this.closed = true;
      this.options.logError(
        `Live session reconnect failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  };

  private clearSettleTimer = (): void => {
    if (this.settleTimer !== null) clearTimeout(this.settleTimer);
    this.settleTimer = null;
  };

  private resetCallerSpeechSettleTimer = (): void => {
    const delay =
      this.inputSpeechStoppedAtMs !== null
        ? this.answerSettleMs()
        : TRANSCRIPT_SETTLE_MS;
    this.armCallerSpeechSettleTimer(delay);
  };

  private armCallerSpeechSettleTimer = (delay: number): void => {
    if (this.callerSpeechSettleTimer !== null)
      clearTimeout(this.callerSpeechSettleTimer);
    if (this.callerSpeechSettling === null) {
      this.callerSpeechSettling = new Promise((resolve) => {
        this.callerSpeechSettled = resolve;
      });
    }
    this.callerSpeechSettleTimer = setTimeout(() => {
      this.callerSpeechSettleTimer = null;
      const settled = this.callerSpeechSettled;
      this.callerSpeechSettled = null;
      this.callerSpeechSettling = null;
      settled?.();
    }, delay);
  };

  private waitForCallerSpeechToSettle = (): Promise<void> =>
    this.callerSpeechSettling ?? Promise.resolve();

  listenForUtterances = (handler: (event: VoiceUtterance) => void): void => {
    this.utteranceListener = handler;
  };

  listenForSpeechActivity = (handler: () => void): void => {
    this.speechActivityListener = handler;
  };

  listenForSpeech = (handler: (speech: VoiceSpeech) => void): void => {
    this.speechListener = handler;
  };

  private settleTranscriptReply = (): void => {
    this.settleTimer = null;
    if (this.transcriptBuffer === '') return;
    if (this.collecting && this.participantTurnBeforeConsentVoice) {
      const spokenBeforeVoice = classifyConsentAnswer(
        this.transcriptBuffer.trim(),
        'recording-and-transcription',
      );
      this.participantTurnBeforeConsentVoice = false;
      if (
        spokenBeforeVoice.recording !== 'refused' &&
        spokenBeforeVoice.transcription !== 'refused'
      ) {
        this.transcriptBuffer = '';
        return;
      }
    }
    const classifiedAnswer = classifyConsentAnswer(
      this.transcriptBuffer.trim(),
      'recording-and-transcription',
    );
    const decisive =
      (classifiedAnswer.recording === 'ok' &&
        classifiedAnswer.transcription === 'ok') ||
      (classifiedAnswer.recording === 'refused' &&
        classifiedAnswer.transcription === 'refused') ||
      /次の議題|次に進|次へ|次の話題|次の項目/.test(this.transcriptBuffer);
    const partialConsentRefusal =
      classifiedAnswer.recording === 'refused' &&
      classifiedAnswer.transcription === 'unclear';
    if (
      this.inputSpeechStoppedAtMs !== null &&
      !this.lastTranscriptArrivedAfterSpeechStopped &&
      !decisive &&
      !partialConsentRefusal
    ) {
      const utterance = this.transcriptBuffer.trim();
      const answersQuestion = this.collecting;
      this.collecting = false;
      this.replySettledWithoutTranscriptCompletion = true;
      this.utteranceListener?.({
        utterance,
        reply: classifyConsentUtterance(utterance),
      });
      const reply: VoiceConsentReplyEvent = {
        reply: classifyConsentUtterance(utterance),
        utterance,
        atMs:
          (this.inputSpeechStartedAtMs ?? Date.now()) + TRANSCRIPT_SETTLE_MS,
      };
      if (answersQuestion) this.handOverConsentReply(reply);
      else this.deliverConsentReply(reply);
      if (isCompleteSentence(utterance)) this.settleCallerSpeechNow();
      return;
    }
    const utterance = this.transcriptBuffer;
    this.transcriptBuffer = '';
    this.settleCallerSpeechNow();
    const startedAtMs = this.inputSpeechStartedAtMs ?? Date.now();
    const speechId = this.inputSpeechId ?? randomUUID();
    const wasCollecting = this.collecting;
    this.collecting = false;
    this.speechListener?.({
      speechId,
      speakerRole: 'participant',
      text: utterance.trim(),
      startedAtMs,
      completed: true,
    });
    const normalizedUtterance = utterance.trim();
    const replyWasAlreadySettled = this.replySettledWithoutTranscriptCompletion;
    this.replySettledWithoutTranscriptCompletion = false;
    if (!replyWasAlreadySettled)
      this.utteranceListener?.({
        utterance: normalizedUtterance,
        reply: classifyConsentUtterance(normalizedUtterance),
      });
    const continuesReply =
      !wasCollecting &&
      this.handedOverReplyText !== null &&
      !['', this.handedOverReplyText].includes(normalizeSpeechText(utterance));
    if (!continuesReply && (!wasCollecting || replyWasAlreadySettled)) return;
    const reply: VoiceConsentReplyEvent = {
      reply: classifyConsentUtterance(normalizedUtterance),
      utterance: normalizedUtterance,
      atMs: startedAtMs + TRANSCRIPT_SETTLE_MS,
    };
    if (continuesReply) this.keepConsentReplyContinuation(reply);
    else this.handOverConsentReply(reply);
  };
}
