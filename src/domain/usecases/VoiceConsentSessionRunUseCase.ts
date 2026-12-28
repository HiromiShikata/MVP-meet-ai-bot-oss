import { FacilitatorConfig } from '../entities/FacilitatorConfig';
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

export const CAPTION_ATTRIBUTION_WAIT_MS = 3000;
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

type QuestionOutcome = 'ok' | 'refused' | 'undecided' | 'stopped';

export class VoiceConsentSessionRunUseCase implements RecordingConsentGate {
  private readonly consentDecider = new VoiceConsentDecideUseCase();
  private readonly costDecider = new VoiceSessionCostDecideUseCase();
  private readonly participantDecider =
    new VoiceAnswerParticipantDecideUseCase();
  private captionRows: VoiceCaptionRow[] = [];
  private readonly facilitation: FacilitationRunUseCase | null;
  private closing: Promise<void> | null = null;
  private consentActive = false;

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
      agenda?: string;
      facilitator?: FacilitatorConfig | null;
    },
  ) {
    this.facilitation = options.facilitator
      ? new FacilitationRunUseCase({
          config: options.facilitator,
          speak: (text) => options.session.speak(text),
          log: options.log,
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
    });
    this.options.session.listenForUtterances(this.handleUtterance);
    this.options.session.listenForSpeechActivity(() =>
      this.facilitation?.onSpeechActivity(this.options.now()),
    );
    const greeting = this.facilitation?.greet() ?? null;
    if (greeting !== null && greeting !== '') {
      await this.options.session.speak(greeting);
    }

    const recording = await this.askQuestion(
      'recording-and-transcription',
      RECORDING_CONSENT_QUESTION,
    );
    if (recording === 'ok') {
      if (this.mustStop()) return this.finishNotGranted();
      this.consentActive = true;
      void this.watchCost().catch((error) => this.options.log(String(error)));
      return 'granted';
    }
    if (recording !== 'refused' || this.mustStop()) {
      return this.finishNotGranted();
    }
    const transcription = await this.askQuestion(
      'transcription',
      TRANSCRIPTION_CONSENT_QUESTION,
    );
    if (transcription === 'ok' && !this.mustStop()) {
      this.consentActive = true;
      void this.watchCost().catch((error) => this.options.log(String(error)));
      return 'transcription-only';
    }
    return this.finishNotGranted();
  };

  noteCaption = (line: TranscriptLine): void => {
    this.captionRows.push({
      speaker: line.speaker,
      text: line.text,
      atMs: this.options.now(),
    });
    if (this.captionRows.length > MAX_CAPTION_ROWS) {
      this.captionRows.splice(0, this.captionRows.length - MAX_CAPTION_ROWS);
    }
  };

  tickFacilitation = async (): Promise<void> => {
    if (this.closing !== null || this.facilitation === null) return;
    await this.facilitation.tick(this.options.now());
  };

  close = (): Promise<void> => {
    this.facilitation?.stop();
    return (this.closing ??= this.options.session.close());
  };

  private handleUtterance = ({ utterance }: VoiceUtterance): void => {
    this.facilitation?.onUtterance(utterance);
    if (!this.consentActive) return;
    if (!isStopRecordingRequest(utterance)) return;
    this.consentActive = false;
    this.options.log(`Recording stopped by voice: ${utterance}`);
    this.options.onStopRequested?.();
  };

  private askQuestion = async (
    question: VoiceConsentQuestion,
    text: string,
  ): Promise<QuestionOutcome> => {
    let state = this.consentDecider.startAsking(this.options.now());
    await this.recordState(question, state, null);
    await this.options.session.speak(text);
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
      if (this.mustStop()) return 'stopped';
      const previous: VoiceConsentState = state;
      let answer: VoiceAnswerParticipantDecision | null = null;
      let event: VoiceConsentEvent;
      if (reply) {
        answer = await this.attributeAnswer(reply, askedAtMs);
        event = {
          kind: 'reply',
          reply: this.consentReplyOf(reply.reply, answer.participant),
          utterance: reply.utterance,
          atMs: reply.atMs,
        };
      } else {
        event = { kind: 'time-passed', nowMs: this.options.now() };
      }
      state = this.consentDecider.run({ state, event });
      if (state === previous) continue;
      await this.recordState(question, state, answer);
      if (state.phase === 'asking') {
        await this.options.session.speak(text);
      }
    }
    if (state.phase === 'granted') return 'ok';
    if (state.phase === 'refused') return 'refused';
    return 'undecided';
  };

  private consentReplyOf = (
    reply: VoiceConsentReply,
    participant: VoiceAnswerParticipant,
  ): VoiceConsentReply => {
    if (reply === 'refused') return 'refused';
    if (reply === 'ok' && participant === 'external') return 'ok';
    return 'unclear';
  };

  private attributeAnswer = async (
    reply: VoiceConsentReplyEvent,
    askedAtMs: number,
  ): Promise<VoiceAnswerParticipantDecision> => {
    await this.options.sleep(CAPTION_ATTRIBUTION_WAIT_MS);
    const decision = this.participantDecider.run({
      utterance: reply.utterance,
      captionRows: this.captionRows,
      fromMs: askedAtMs,
      toMs: reply.atMs + CAPTION_ATTRIBUTION_WAIT_MS,
      internalSpeakerNames: this.internalSpeakerNames(),
      externalSpeakerNames: this.externalSpeakerNames(),
    });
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
    this.costDecider.run({
      billedSeconds: this.options.session.billedSeconds(),
      limitUsd: this.options.costLimitUsd,
    }).type === 'close';

  private finishNotGranted = async (): Promise<'not-granted'> => {
    await this.close();
    return 'not-granted';
  };

  private recordState = async (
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
    await this.options.consentRecordRepository.append(record);
  };

  private watchCost = async (): Promise<void> => {
    try {
      while (!this.mustStop()) {
        const before = this.options.now();
        await this.options.sleep(1000);
        if (this.mustStop()) break;
        const remaining = 1000 - (this.options.now() - before);
        if (remaining > 0)
          await new Promise<void>((resolve) =>
            setTimeout(resolve, remaining).unref(),
          );
      }
    } finally {
      await this.close();
    }
  };
}
