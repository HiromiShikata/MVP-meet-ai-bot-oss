import { FacilitatorConfig } from '../entities/FacilitatorConfig';
import { VoiceSpeech } from '../entities/VoiceSpeech';
import { TranscriptLine } from '../entities/TranscriptLine';
import { VoiceAnswerParticipant } from '../entities/VoiceAnswerParticipant';
import { VoiceConsentEvent } from '../entities/VoiceConsentEvent';
import { VoiceConsentReply } from '../entities/VoiceConsentReply';
import {
  VoiceConsentQuestion,
  VoiceConsentRecord,
} from '../entities/VoiceConsentRecord';
import { VoiceConsentState } from '../entities/VoiceConsentState';
import {
  VoiceAssistantSessionRepository,
  VoiceConsentReplyEvent,
  VoiceUtterance,
} from './adapter-interfaces/VoiceAssistantSessionRepository';
import { VoiceConsentRecordRepository } from './adapter-interfaces/VoiceConsentRecordRepository';
import {
  RecordingConsentGate,
  RecordingConsentScope,
} from './adapter-interfaces/RecordingConsentGate';
import { buildFacilitatorInstructions } from './FacilitatorInstructionsBuildUseCase';
import { FacilitationRunUseCase } from './FacilitationRunUseCase';
import {
  VoiceConsentDecideUseCase,
  VOICE_CONSENT_NO_ANSWER_TIMEOUT_MS,
} from './VoiceConsentDecideUseCase';
import { VoiceSessionCostDecideUseCase } from './VoiceSessionCostDecideUseCase';
import {
  VoiceAnswerParticipantDecideUseCase,
  VoiceAnswerParticipantDecision,
  VoiceCaptionRow,
} from './VoiceAnswerParticipantDecideUseCase';
import { ConversationRecorder } from './adapter-interfaces/ConversationRecorder';
import { classifyConsentAnswer } from './VoiceConsentAnswerClassifyUseCase';
import { MeetSessionRepository } from './adapter-interfaces/MeetSessionRepository';
import { MeetParticipantDirectory } from './adapter-interfaces/MeetParticipantDirectory';
import {
  decideParticipantSpeakerName,
  decideAnswerParticipant,
  normalizeForMatch,
  namesMatch,
  rowCarriesAnswer,
} from './VoiceAnswerParticipantDecideUseCase';

export const CAPTION_ATTRIBUTION_MAX_WAIT_MS = 0;
const MAX_CAPTION_ROWS = 500;

const STOP_REQUEST_PATTERN =
  /((録画|文字起こし).{0,8}(止めて|やめて|停止して|止めろ|やめろ|停止しろ))|((止めて|やめて|停止して).{0,8}(録画|文字起こし))/;
const NEGATED_OR_QUESTION_PATTERN =
  /ない|ず|はいけ|ません|ませんか|ですか|でしょうか|か？|か\?|だめ|不要|駄目/;

export const isStopRecordingRequest = (utterance: string): boolean =>
  STOP_REQUEST_PATTERN.test(utterance) &&
  !NEGATED_OR_QUESTION_PATTERN.test(utterance);

export const RECORDING_CONSENT_QUESTION =
  '議事録の作成のために録画と文字起こしを行って良いでしょうか？';
export const TRANSCRIPTION_CONSENT_QUESTION =
  'では文字起こしはよろしいでしょうか？';

const configuredLine = (
  config: FacilitatorConfig | null | undefined,
  sceneKey:
    | 'consentBoth'
    | 'consentTranscriptOnly'
    | 'grantedBoth'
    | 'grantedTranscriptOnly'
    | 'refusedBoth'
    | 'notHeard'
    | 'stopRequested',
  fallback: string,
): string => {
  const text = config?.spokenLines?.[sceneKey];
  return text !== undefined && text.trim() !== '' ? text : fallback;
};

const normalizeQuestionGuardText = (text: string): string =>
  text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\p{P}\p{S}\s]/gu, '');

type QuestionOutcome =
  'ok' | 'refused' | 'both-refused' | 'undecided' | 'stopped';

export class VoiceConsentSessionRunUseCase implements RecordingConsentGate {
  private readonly consentDecider = new VoiceConsentDecideUseCase();
  private readonly costDecider = new VoiceSessionCostDecideUseCase();
  private readonly participantDecider =
    new VoiceAnswerParticipantDecideUseCase();
  private captionRows: VoiceCaptionRow[] = [];
  private readonly facilitation: FacilitationRunUseCase | null;
  private closing: Promise<void> | null = null;
  private consentActive = false;
  private recordingStartedAtMs: number | null = null;
  private closingSpokenAtMs: number | null = null;
  private stopSpeech: Promise<void> | null = null;
  private stopRequested = false;

  private costLimitStopRequested = false;
  private recordStateChain: Promise<void> = Promise.resolve();

  constructor(
    readonly options: {
      session: VoiceAssistantSessionRepository;
      consentRecordRepository: VoiceConsentRecordRepository;
      costLimitUsd: number;
      now: () => number;
      sleep: (ms: number) => Promise<void>;
      isStopped: () => boolean;
      log: (message: string) => void;
      onStopRequested?: () => void;
      onCostLimitReached?: () => void | Promise<void>;
      agenda?: string;
      facilitator?: FacilitatorConfig | null;
      recorder?: {
        prepare?: () => Promise<void>;
        start: () => Promise<void>;
        recordingOriginAtMs?: () => number | null;
      };
      conversationRecorder?: ConversationRecorder;
      participantDirectory?:
        | (MeetParticipantDirectory &
            Partial<Pick<MeetSessionRepository, 'countOtherParticipants'>>)
        | null;
    },
  ) {
    this.facilitation = options.facilitator
      ? new FacilitationRunUseCase({
          config: options.facilitator,
          speak: (text) => options.session.speak(text),
          log: options.log,
          onSpoken: (text) => {
            if (text === options.facilitator?.closingText)
              this.closingSpokenAtMs = options.now();
          },
        })
      : null;
  }

  requestRecordingConsent = async (): Promise<RecordingConsentScope> => {
    if (this.mustStop()) return this.finishNotGranted();
    const instructions = buildFacilitatorInstructions(
      this.options.facilitator ?? null,
    );
    await this.options.session.open({
      instructions: this.options.agenda
        ? `${instructions}\n今日の議題: ${this.options.agenda}`
        : instructions,
      ...(this.options.facilitator?.voice === undefined
        ? {}
        : { voice: this.options.facilitator.voice }),
    });
    if (this.options.recorder?.prepare) await this.options.recorder.prepare();
    this.options.session.listenForUtterances(this.handleUtterance);
    this.options.session.listenForSpeech?.(this.handleSpeech);
    const greeting = this.facilitation?.greet() ?? null;
    const greetingSpeech =
      greeting !== null && greeting !== ''
        ? this.options.session.speak(greeting)
        : Promise.resolve();
    void this.options.participantDirectory
      ?.listOtherParticipantNames()
      .catch((error) =>
        this.options.log(`Participant directory unavailable: ${String(error)}`),
      );

    const recording = await this.askQuestion(
      'recording-and-transcription',
      configuredLine(
        this.options.facilitator,
        'consentBoth',
        RECORDING_CONSENT_QUESTION,
      ),
    );
    await greetingSpeech;
    if (recording === 'ok') {
      if (this.mustStop()) return this.finishNotGranted();
      let acknowledgement: Promise<void> | null = null;
      try {
        await this.options.conversationRecorder?.clearCaption?.();
        this.recordingStartedAtMs = this.options.now();
        const recordingStart =
          this.options.recorder?.start() ?? Promise.resolve();
        const failedAtOnce = await Promise.race([
          recordingStart.then(
            () => false,
            () => true,
          ),
          new Promise<boolean>((resolve) => setTimeout(resolve, 0, false)),
        ]);
        if (!failedAtOnce)
          acknowledgement = this.options.session.speak(
            configuredLine(
              this.options.facilitator,
              'grantedBoth',
              'ありがとうございます。では開始させていただきます。',
            ),
          );
        await recordingStart;
        this.options.conversationRecorder?.noteRecordingStarted(
          this.options.recorder?.recordingOriginAtMs?.() ??
            this.recordingStartedAtMs,
        );
        await acknowledgement;
      } catch (error) {
        this.options.log(`Recording start failed: ${String(error)}`);
        await this.options.session.speak(
          acknowledgement === null
            ? configuredLine(
                this.options.facilitator,
                'grantedTranscriptOnly',
                'ありがとうございます。では文字起こしだけ開始させていただきます。',
              )
            : '申し訳ありません。録画は開始できませんでした。文字起こしだけ開始させていただきます。',
        );
        await this.options.conversationRecorder?.grantConsent();
        this.consentActive = true;
        void this.watchCost();
        return 'transcription-only';
      }
      await this.options.conversationRecorder?.grantConsent();
      this.consentActive = true;
      void this.watchCost();
      return 'granted';
    }
    if (recording === 'both-refused') {
      if (!this.mustStop() && !this.stopRequested)
        await this.options.session.speak(
          configuredLine(
            this.options.facilitator,
            'refusedBoth',
            '承知いたしました。録画も文字起こしもいたしません。それでは失礼いたします。',
          ),
        );
      await this.discardConversationLog();
      return this.finishNotGranted();
    }
    if (this.mustStop()) return this.finishNotGranted();
    if (recording !== 'refused') return this.finishNotGranted();
    const transcription = await this.askQuestion(
      'transcription',
      configuredLine(
        this.options.facilitator,
        'consentTranscriptOnly',
        TRANSCRIPTION_CONSENT_QUESTION,
      ),
    );
    if (transcription === 'ok' && !this.mustStop()) {
      await this.options.session.speak(
        configuredLine(
          this.options.facilitator,
          'grantedTranscriptOnly',
          'ありがとうございます。では文字起こしだけ開始させていただきます。',
        ),
      );
      await this.options.conversationRecorder?.grantConsent();
      this.consentActive = true;
      void this.watchCost();
      return 'transcription-only';
    }
    if (!this.mustStop() && !this.stopRequested)
      await this.options.session.speak(
        configuredLine(
          this.options.facilitator,
          'refusedBoth',
          '承知いたしました。録画も文字起こしもいたしません。それでは失礼いたします。',
        ),
      );
    await this.discardConversationLog();
    return this.finishNotGranted();
  };

  recordingClosingSpokenAtMs = (): number | null => this.closingSpokenAtMs;

  noteCaption = (line: TranscriptLine): void => {
    this.options.conversationRecorder?.noteCaption(line);
    this.captionRows.push({
      speaker: line.speaker,
      text: line.text,
      atMs: this.options.now(),
    });
    if (this.captionRows.length > MAX_CAPTION_ROWS) {
      this.captionRows.splice(0, this.captionRows.length - MAX_CAPTION_ROWS);
    }
    const botSpeakerName = this.options.facilitator?.botSpeakerName;
    if (
      this.options.session.isClosed() &&
      (line.speaker === null ||
        botSpeakerName === undefined ||
        !namesMatch(line.speaker, botSpeakerName)) &&
      isStopRecordingRequest(line.text)
    )
      this.requestStop();
  };

  tickFacilitation = async (): Promise<void> => {
    if (this.closing !== null || this.facilitation === null) return;
    await this.facilitation.tick(this.options.now());
  };

  close = (): Promise<void> => {
    this.facilitation?.stop();
    return (this.closing ??= (async () => {
      await this.options.conversationRecorder?.flush();
      await this.options.session.close();
    })());
  };

  private handleUtterance = ({ utterance }: VoiceUtterance): void => {
    this.facilitation?.onUtterance(utterance);
    void this.facilitation?.tick(this.options.now());
    if (this.stopRequested) return;
    if (!isStopRecordingRequest(utterance)) return;
    this.requestStop();
  };

  private requestStop = (): void => {
    if (this.stopRequested) return;
    this.consentActive = false;
    this.stopRequested = true;
    this.options.log('Recording stopped by voice.');
    this.stopSpeech = this.options.session
      .speak(
        configuredLine(
          this.options.facilitator,
          'stopRequested',
          '承知いたしました。録画と文字起こしを止めて、これまでの記録も削除いたします。',
        ),
      )
      .catch((error) => {
        this.options.log(`Stop response failed: ${String(error)}`);
      });
    void this.discardStoppedConversation();
  };

  private discardStoppedConversation = async (): Promise<void> => {
    // The stop callback runs first and synchronously, so the transcript stops
    // accepting lines in the same turn as the stop request.
    try {
      await this.options.onStopRequested?.();
    } catch (error) {
      this.options.log(`Stop recording callback failed: ${String(error)}`);
    }
    try {
      await this.options.conversationRecorder?.discard();
    } catch (error) {
      this.options.log(`Stop recording discard failed: ${String(error)}`);
    }
  };

  private handleSpeech = (speech: VoiceSpeech): void => {
    if (speech.speakerRole === 'participant') {
      if (speech.completed)
        this.facilitation?.onSpeechEnded(speech.startedAtMs);
      else {
        this.facilitation?.onSpeechStarted();
        if (speech.text !== '')
          this.facilitation?.onParticipantWords(this.options.now());
      }
    } else if (speech.text === '') {
      if (speech.completed) this.facilitation?.onBotVoiceEnded();
      else this.facilitation?.onBotVoiceStarted();
    }
    this.options.conversationRecorder?.noteSpeech(speech);
  };

  private askQuestion = async (
    question: VoiceConsentQuestion,
    text: string,
  ): Promise<QuestionOutcome> => {
    let state = this.consentDecider.startAsking(this.options.now());
    void this.recordState(question, state, null);
    void this.options.session.speak(text);
    let questionOwed = false;
    let questionDeferred = false;
    const reAsk = async (): Promise<void> => {
      await this.options.session.speak(
        configuredLine(
          this.options.facilitator,
          'notHeard',
          'すみません、もう一度お伺いしてもよろしいでしょうか？',
        ),
        'unless-participant-answers',
      );
      questionOwed =
        !questionDeferred &&
        this.options.session.participantSpokeSinceReAskStarted();
      await this.options.session.speak(text, 'unless-participant-answers');
    };
    while (state.phase === 'asking') {
      if (this.mustStop()) return 'stopped';
      const askedAtMs = state.askedAtMs;
      const timeoutMs = Math.max(
        0,
        Math.min(
          1000,
          askedAtMs + VOICE_CONSENT_NO_ANSWER_TIMEOUT_MS - this.options.now(),
        ),
      );
      const reply = await this.options.session.waitForConsentReply(timeoutMs);
      const otherParticipantCount =
        await this.options.participantDirectory?.countOtherParticipants?.();
      if (otherParticipantCount === 0) return 'stopped';
      if (this.stopRequested) {
        await this.stopSpeech;
        return 'stopped';
      }
      if (this.mustStop()) return 'stopped';
      const previous: VoiceConsentState = state;
      let answer: VoiceAnswerParticipantDecision | null = null;
      let event: VoiceConsentEvent;
      if (reply) {
        const classifiedAnswer = classifyConsentAnswer(
          reply.utterance,
          question,
        );
        const normalizedReply = normalizeQuestionGuardText(reply.utterance);
        const normalizedQuestion = normalizeQuestionGuardText(text);
        const normalizedNotHeard = normalizeQuestionGuardText(
          configuredLine(
            this.options.facilitator,
            'notHeard',
            'すみません、もう一度お伺いしてもよろしいでしょうか？',
          ),
        );
        if (
          normalizedReply === normalizedQuestion ||
          normalizedReply === normalizedNotHeard
        )
          continue;
        if (
          reply.reply === 'refused' ||
          classifiedAnswer.recording === 'refused'
        ) {
          event = {
            kind: 'reply',
            reply: 'refused',
            utterance: reply.utterance,
            atMs: reply.atMs,
          };
          state = this.consentDecider.run({ state, event });
          void this.attributeAnswer(reply, askedAtMs)
            .then((attributedAnswer) =>
              this.recordState(question, state, attributedAnswer),
            )
            .catch((error) =>
              this.options.log(`Consent record failed: ${String(error)}`),
            );
          if (
            question === 'recording-and-transcription' &&
            classifiedAnswer.transcription === 'refused'
          ) {
            return 'both-refused';
          }
          return 'refused';
        }
        answer = await this.attributeAnswer(reply, askedAtMs);
        event = {
          kind: 'reply',
          reply: this.consentReplyOf(
            reply.utterance,
            question,
            answer.participant,
          ),
          utterance: reply.utterance,
          atMs: reply.atMs,
        };
      } else {
        event = { kind: 'time-passed', nowMs: this.options.now() };
      }
      if (questionOwed && event.kind === 'reply' && event.reply === 'unclear') {
        state = { phase: 'asking', askedAtMs: event.atMs, askCount: 2 };
        continue;
      }
      if (
        questionOwed &&
        event.kind === 'time-passed' &&
        event.nowMs - askedAtMs >= VOICE_CONSENT_NO_ANSWER_TIMEOUT_MS
      ) {
        questionOwed = false;
        questionDeferred = true;
        state = { phase: 'asking', askedAtMs: event.nowMs, askCount: 2 };
        this.options.session.startReAsk();
        await reAsk();
        continue;
      }
      state = this.consentDecider.run({ state, event });
      if (state === previous) continue;
      if (state.phase === 'asking') this.options.session.startReAsk();
      await this.recordState(question, state, answer);
      if (state.phase === 'asking') await reAsk();
    }
    if (state.phase === 'granted') return 'ok';
    if (state.phase === 'refused') return 'refused';
    return 'undecided';
  };

  private consentReplyOf = (
    utterance: string,
    question: VoiceConsentQuestion,
    participant: VoiceAnswerParticipant,
  ): VoiceConsentReply => {
    const answer = classifyConsentAnswer(utterance, question);
    const reply =
      question === 'recording-and-transcription'
        ? answer.recording
        : answer.transcription;
    if (reply === 'refused') return 'refused';
    if (reply === 'ok' && participant === 'external') return 'ok';
    return 'unclear';
  };

  private attributeAnswer = async (
    reply: VoiceConsentReplyEvent,
    askedAtMs: number,
  ): Promise<VoiceAnswerParticipantDecision> => {
    let elapsedMs = 0;
    const participantNames =
      (await this.options.participantDirectory?.listOtherParticipantNames()) ??
      [];
    const activeSpeakerNames =
      (await this.options.participantDirectory?.listActiveSpeakerNames()) ?? [];
    const captionSpeakerName =
      this.captionRows
        .slice()
        .reverse()
        .find(
          (row) =>
            row.speaker !== null &&
            rowCarriesAnswer(
              normalizeForMatch(row.text),
              normalizeForMatch(reply.utterance),
            ),
        )?.speaker ?? null;
    const decidedSpeakerName = decideParticipantSpeakerName({
      participantNames,
      activeSpeakerNames,
      captionSpeakerName,
    });
    let decision = this.participantDecider.run({
      utterance: reply.utterance,
      captionRows: this.captionRows,
      fromMs: askedAtMs,
      toMs: reply.atMs,
      internalSpeakerNames: this.internalSpeakerNames(),
      externalSpeakerNames: this.externalSpeakerNames(),
    });
    if (decidedSpeakerName !== null) {
      const participant = decideAnswerParticipant({
        speakerName: decidedSpeakerName,
        internalSpeakerNames: this.internalSpeakerNames(),
        externalSpeakerNames: this.externalSpeakerNames(),
      });
      if (captionSpeakerName === null && participant === 'internal') {
        decision = {
          participant,
          speakerName: decidedSpeakerName,
        };
      }
    }
    while (
      decision.participant === 'unidentified' &&
      elapsedMs < CAPTION_ATTRIBUTION_MAX_WAIT_MS
    ) {
      const sleepMs = Math.min(
        100,
        CAPTION_ATTRIBUTION_MAX_WAIT_MS - elapsedMs,
      );
      await this.options.sleep(sleepMs);
      elapsedMs += sleepMs;
      decision = this.participantDecider.run({
        utterance: reply.utterance,
        captionRows: this.captionRows,
        fromMs: askedAtMs,
        toMs: reply.atMs + elapsedMs,
        internalSpeakerNames: this.internalSpeakerNames(),
        externalSpeakerNames: this.externalSpeakerNames(),
      });
    }
    this.options.log(
      `Consent answer "${reply.reply}" was given by a ${decision.participant} participant.`,
    );
    return decision;
  };

  private internalSpeakerNames = (): string[] =>
    this.options.facilitator
      ? [
          this.options.facilitator.botSpeakerName,
          ...this.options.facilitator.internalSpeakerNames,
        ]
      : [];

  private externalSpeakerNames = (): string[] =>
    this.options.facilitator
      ? this.options.facilitator.externalSpeakerNames
      : [];

  private mustStop = (): boolean =>
    this.closing !== null ||
    this.options.isStopped() ||
    this.costLimitReached();

  private costLimitReached = (): boolean =>
    this.costDecider.run({
      billedSeconds: this.options.session.billedSeconds(),
      limitUsd: this.options.costLimitUsd,
    }).type === 'close';

  private finishNotGranted = async (): Promise<'not-granted'> => {
    await this.recordStateChain;
    await this.options.conversationRecorder?.discard();
    await this.close();
    return 'not-granted';
  };

  private recordState = (
    question: VoiceConsentQuestion,
    state: VoiceConsentState,
    answer: VoiceAnswerParticipantDecision | null,
  ): Promise<void> => {
    const record: VoiceConsentRecord = {
      question,
      state,
      recordedAtMs: this.options.now(),
      participant: answer?.participant ?? null,
      speakerName: answer?.speakerName ?? null,
    };
    this.recordStateChain = this.recordStateChain
      .then(() => this.options.consentRecordRepository.append(record))
      .catch((error) => {
        this.options.log(`Consent record failed: ${String(error)}`);
      });
    return this.recordStateChain;
  };

  private discardConversationLog = async (): Promise<void> => {
    await this.options.conversationRecorder?.discard();
  };

  private watchCost = async (): Promise<void> => {
    try {
      while (!this.mustStop()) {
        const before = this.options.now();
        await this.options.sleep(1000);
        if (this.mustStop()) break;
        const elapsed = this.options.now() - before;
        if (elapsed <= 0) break;
        const remaining = 1000 - elapsed;
        if (remaining > 0)
          await new Promise<void>((resolve) =>
            setTimeout(resolve, remaining).unref(),
          );
      }
    } finally {
      // The cost limit ends the voice session; the recording must end with it.
      if (
        !this.costLimitStopRequested &&
        this.closing === null &&
        !this.stopRequested &&
        this.costLimitReached()
      ) {
        this.costLimitStopRequested = true;
        try {
          await this.options.onCostLimitReached?.();
        } catch (error) {
          this.options.log(`Cost limit stop failed: ${String(error)}`);
        }
      }
      await this.close();
    }
  };
}
