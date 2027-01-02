import { FacilitatorConfig } from '../entities/FacilitatorConfig';
import { decideTimeAnnouncements } from './FacilitatorTimeAnnouncementDecideUseCase';
import { FacilitationSpeechDelivery } from './adapter-interfaces/VoiceAssistantSessionRepository';

export const FACILITATION_QUIET_MS = 1500;
export const REPLY_QUIET_MS = 200;
export const FACILITATION_TICK_MS = 50;
export const ANSWER_WAIT_MS = 6000;
export const WORDLESS_VOICE_LIMIT_MS = 6000;
export const QUEUED_LINE_AFTER_BOT_VOICE_MS = 1000;
export const CLOSING_QUIET_MS = 700;
export const CLOSING_AFTER_SENTENCE_VOICE_MS = 400;
const SENTENCE_END_PATTERN = /[。．！？!?.]$/u;

export const CLOSING_RECORDING_END_TEXT =
  '録画は、皆様のご退出とともに終了いたします。';
const AGENDA_FINISHED_TEXT = '議題は以上です。';
const NEXT_ITEM_REFERENCE = '(?:次の(?:議題|話題|項目)|次へ|次に)';
const HAND_OFF_REQUEST =
  '(?:お願い(?:します)?|進んで(?:ください)?|お進みください|移って(?:ください|もらって)|進みましょうか?|進めてください|進めましょうか?|移りましょうか?|始めましょうか?|いきましょうか?|行きましょうか?|しましょうか?)';
const AGENDA_MOVE_PATTERN = new RegExp(
  `(?:${NEXT_ITEM_REFERENCE}(?:[にへを])?[、\\s]*${HAND_OFF_REQUEST}|(?:次へ|次の(?:議題|話題|項目)へ)(?=$|[、。！？!?]))`,
  'u',
);

export const isAgendaHandOffRequest = (utterance: string): boolean =>
  AGENDA_MOVE_PATTERN.test(utterance);

export const timeAnnouncementText = (minutesLeft: number): string =>
  `お時間まで残り約${minutesLeft}分です。`;

const configuredLine = (
  config: FacilitatorConfig,
  sceneKey: 'timeRemaining' | 'wrapUp',
): string | null => {
  const text = config.spokenLines?.[sceneKey];
  return text !== undefined && text.trim() !== '' ? text : null;
};

export const isSpeechQuiet = (input: {
  nowMs: number;
  lastSpeechActivityAtMs: number;
  quietMs?: number;
}): boolean =>
  input.nowMs - input.lastSpeechActivityAtMs >=
  (input.quietMs ?? FACILITATION_QUIET_MS);

type QueuedLine = {
  text: string;
  delivery: FacilitationSpeechDelivery;
  waitsForOwedAnswer: boolean;
  quietMs: number;
  agendaIndex: number | null;
  requestStartedAtMs: number | null;
};

export type SelfSpokenText = {
  speechId: string;
  startedAtMs: number;
  text: string;
};

const SELF_SPOKEN_TEXT_LIMIT = 20;

const normalizeForMatch = (text: string): string =>
  text.replace(/[\s\p{P}]/gu, '');

export class FacilitationRunUseCase {
  private readonly queue: QueuedLine[] = [];
  private readonly announcedMinutes: number[] = [];
  private greeted = false;
  private closingQueued = false;
  private heldUntilConsentSettled = false;
  private agendaIndex = 1;
  private lastSpeechActivityAtMs = Number.NEGATIVE_INFINITY;
  private participantSpeechActive = false;
  private participantSpeechStartedAtMs: number | null = null;
  private readonly selfSpokenTexts = new Map<string, SelfSpokenText>();
  private lastParticipantWordsAtMs = Number.NEGATIVE_INFINITY;
  private answerOwedSinceMs: number | null = null;
  private answerOwedAwaitsVoiceEnd = false;
  private botVoiceActive = false;
  private botVoiceEndedAtMs: number | null = null;
  private voiceStoppedAtMs: number | null = null;
  private queueWaitingSinceMs: number | null = null;
  private speaking = false;
  private stopped = false;

  constructor(
    readonly options: {
      config: FacilitatorConfig;
      speak: (
        text: string,
        delivery: FacilitationSpeechDelivery,
      ) => Promise<void>;
      log: (message: string) => void;
      onSpoken?: (spoken: {
        text: string;
        delivery: FacilitationSpeechDelivery;
      }) => void;
      onAgendaAdvanced?: (currentAgendaIndex: number) => void;
      isRecording?: () => boolean;
    },
  ) {}

  greet = (): string | null => {
    if (this.stopped || this.greeted) return null;
    this.greeted = true;
    return this.options.config.greetingText;
  };

  onSpeechActivity = (atMs: number): void => {
    this.lastSpeechActivityAtMs = Math.max(this.lastSpeechActivityAtMs, atMs);
  };

  onSpeechStarted = (startedAtMs?: number): void => {
    this.participantSpeechActive = true;
    this.participantSpeechStartedAtMs = startedAtMs ?? null;
    this.voiceStoppedAtMs = null;
  };

  onSpeechEnded = (
    atMs: number,
    voiceStoppedAtMs: number | null = null,
  ): void => {
    this.participantSpeechActive = false;
    if (voiceStoppedAtMs !== null) this.voiceStoppedAtMs = voiceStoppedAtMs;
    this.lastSpeechActivityAtMs = Math.max(this.lastSpeechActivityAtMs, atMs);
    if (
      this.answerOwedAwaitsVoiceEnd &&
      this.answerOwedSinceMs !== null &&
      atMs >= this.answerOwedSinceMs
    ) {
      this.answerOwedSinceMs = atMs;
      this.answerOwedAwaitsVoiceEnd = false;
    }
  };

  onParticipantWords = (atMs: number): void => {
    this.lastParticipantWordsAtMs = atMs;
    this.answerOwedSinceMs = atMs;
    this.answerOwedAwaitsVoiceEnd = true;
  };

  onBotVoiceStarted = (): void => {
    this.botVoiceActive = true;
    this.answerOwedSinceMs = null;
  };

  onBotVoiceEnded = (atMs: number): void => {
    this.botVoiceActive = false;
    this.botVoiceEndedAtMs = atMs;
  };

  onUtterance = (utterance: string): void => {
    if (this.stopped || !isAgendaHandOffRequest(utterance)) return;
    if (!this.participantSpeechActive)
      this.lastSpeechActivityAtMs = Number.NEGATIVE_INFINITY;
    const item = this.options.config.agenda[this.agendaIndex];
    if (item === undefined) {
      this.queueReply(AGENDA_FINISHED_TEXT);
      return;
    }
    this.agendaIndex += 1;
    this.queueReply(
      item.handOffText,
      this.agendaIndex,
      this.participantSpeechStartedAtMs,
    );
    this.settleHandOffsBySelfSpeech();
  };

  onSelfSpokenText = (spoken: SelfSpokenText): void => {
    if (this.stopped) return;
    this.selfSpokenTexts.delete(spoken.speechId);
    this.selfSpokenTexts.set(spoken.speechId, spoken);
    if (this.selfSpokenTexts.size > SELF_SPOKEN_TEXT_LIMIT) {
      const oldestSpeechId = this.selfSpokenTexts.keys().next().value;
      if (oldestSpeechId !== undefined)
        this.selfSpokenTexts.delete(oldestSpeechId);
    }
    this.settleHandOffsBySelfSpeech();
  };

  holdUntilConsentSettled = (): void => {
    this.heldUntilConsentSettled = true;
  };

  onConsentSettled = (): void => {
    this.heldUntilConsentSettled = false;
  };

  tick = async (nowMs: number): Promise<void> => {
    if (this.stopped) return;
    if (!this.heldUntilConsentSettled) {
      for (const minutes of decideTimeAnnouncements({
        config: this.options.config,
        nowMs,
        alreadyAnnouncedMinutes: this.announcedMinutes,
      })) {
        this.announcedMinutes.push(minutes);
        const sceneKey =
          minutes === 10 ? 'timeRemaining' : minutes === 5 ? 'wrapUp' : null;
        this.queueAnnouncement(
          sceneKey === null
            ? timeAnnouncementText(minutes)
            : (configuredLine(this.options.config, sceneKey) ??
                timeAnnouncementText(minutes)),
          FACILITATION_QUIET_MS,
          'facilitation-line',
        );
      }
      if (!this.closingQueued && nowMs >= this.options.config.meetingEndAtMs) {
        this.closingQueued = true;
        this.queueAnnouncement(
          this.options.isRecording?.()
            ? `${this.options.config.closingText}${CLOSING_RECORDING_END_TEXT}`
            : this.options.config.closingText,
          CLOSING_QUIET_MS,
          'facilitation-closing',
        );
      }
    }
    await this.flush(nowMs);
  };

  stop = (): void => {
    this.stopped = true;
    this.queue.length = 0;
  };

  private queueReply = (
    text: string,
    agendaIndex: number | null = null,
    requestStartedAtMs: number | null = null,
  ): void => {
    const firstAnnouncement = this.queue.findIndex(
      (line) => line.waitsForOwedAnswer,
    );
    this.queue.splice(
      firstAnnouncement === -1 ? this.queue.length : firstAnnouncement,
      0,
      {
        text,
        waitsForOwedAnswer: false,
        delivery: 'facilitation-line',
        quietMs: REPLY_QUIET_MS,
        agendaIndex,
        requestStartedAtMs,
      },
    );
  };

  private queueAnnouncement = (
    text: string,
    quietMs: number,
    delivery: FacilitationSpeechDelivery,
  ): void => {
    this.queue.push({
      text,
      delivery,
      waitsForOwedAnswer: true,
      quietMs,
      agendaIndex: null,
      requestStartedAtMs: null,
    });
  };

  private settleHandOffsBySelfSpeech = (): void => {
    for (const line of [...this.queue]) {
      const { agendaIndex, requestStartedAtMs } = line;
      if (agendaIndex === null || requestStartedAtMs === null) continue;
      const title = this.options.config.agenda[agendaIndex - 1]?.title;
      if (title === undefined) continue;
      const titleText = normalizeForMatch(title);
      const namedItemSpoken = [...this.selfSpokenTexts.values()].some(
        (spoken) =>
          spoken.startedAtMs >= requestStartedAtMs &&
          normalizeForMatch(spoken.text).includes(titleText),
      );
      const queueIndex = this.queue.indexOf(line);
      if (!namedItemSpoken || queueIndex === -1) continue;
      this.queue.splice(queueIndex, 1);
      this.options.onAgendaAdvanced?.(agendaIndex - 1);
    }
  };

  private isAnswerOwed = (nowMs: number): boolean =>
    this.answerOwedSinceMs !== null &&
    nowMs - this.answerOwedSinceMs < ANSWER_WAIT_MS;

  private isParticipantHoldingFloor = (
    nowMs: number,
    waitingSinceMs: number,
    quietMs: number,
  ): boolean => {
    const wordlessForMs =
      nowMs - Math.max(this.lastParticipantWordsAtMs, waitingSinceMs);
    if (wordlessForMs >= WORDLESS_VOICE_LIMIT_MS) return false;
    return (
      this.participantSpeechActive ||
      !isSpeechQuiet({
        nowMs,
        lastSpeechActivityAtMs: this.lastSpeechActivityAtMs,
        quietMs,
      })
    );
  };

  private isParticipantHoldingReply = (
    nowMs: number,
    waitingSinceMs: number,
    quietMs: number,
  ): boolean => {
    const wordlessForMs =
      nowMs - Math.max(this.lastParticipantWordsAtMs, waitingSinceMs);
    if (wordlessForMs >= WORDLESS_VOICE_LIMIT_MS) return false;
    if (this.participantSpeechActive) return true;
    if (this.voiceStoppedAtMs !== null) return false;
    return nowMs - this.lastParticipantWordsAtMs < quietMs;
  };

  private botVoiceGapMs = (line: QueuedLine): number =>
    line.delivery === 'facilitation-closing' && this.lastBotAnswerEndsSentence()
      ? CLOSING_AFTER_SENTENCE_VOICE_MS
      : QUEUED_LINE_AFTER_BOT_VOICE_MS;

  private lastBotAnswerEndsSentence = (): boolean => {
    const last = [...this.selfSpokenTexts.values()].at(-1);
    return last !== undefined && SENTENCE_END_PATTERN.test(last.text.trim());
  };

  private flush = async (nowMs: number): Promise<void> => {
    const line = this.queue[0];
    if (line === undefined) {
      this.queueWaitingSinceMs = null;
      return;
    }
    const waitingSinceMs = (this.queueWaitingSinceMs ??= nowMs);
    if (this.speaking) return;
    if (this.botVoiceActive) return;
    if (line.waitsForOwedAnswer && this.isAnswerOwed(nowMs)) return;
    if (
      this.botVoiceEndedAtMs !== null &&
      nowMs - this.botVoiceEndedAtMs < this.botVoiceGapMs(line)
    )
      return;
    const holding = line.waitsForOwedAnswer
      ? this.isParticipantHoldingFloor(nowMs, waitingSinceMs, line.quietMs)
      : this.isParticipantHoldingReply(nowMs, waitingSinceMs, line.quietMs);
    if (holding) return;
    this.queue.shift();
    if (this.queue.length === 0) this.queueWaitingSinceMs = null;
    const { text, delivery } = line;
    this.speaking = true;
    try {
      await this.options.speak(text, delivery);
      this.options.onSpoken?.({ text, delivery });
      if (line.agendaIndex !== null)
        this.options.onAgendaAdvanced?.(line.agendaIndex - 1);
    } catch (error) {
      this.options.log(
        `Facilitator speech failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      this.speaking = false;
    }
  };
}

export const waitUntilFacilitatorStart = async (input: {
  startAtMs: number;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  shouldStop: () => boolean;
  log: (message: string) => void;
}): Promise<boolean> => {
  if (input.now() < input.startAtMs) {
    input.log(
      `Waiting until the meeting start time ${new Date(input.startAtMs).toISOString()}.`,
    );
  }
  while (!input.shouldStop()) {
    const remainingMs = input.startAtMs - input.now();
    if (remainingMs <= 0) return true;
    await input.sleep(Math.min(remainingMs, 5000));
  }
  return false;
};
