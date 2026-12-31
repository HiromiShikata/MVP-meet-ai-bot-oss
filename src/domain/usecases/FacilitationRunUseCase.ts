import { FacilitatorConfig } from '../entities/FacilitatorConfig';
import { decideTimeAnnouncements } from './FacilitatorTimeAnnouncementDecideUseCase';

export const FACILITATION_QUIET_MS = 1500;
export const REPLY_QUIET_MS = 700;
export const FACILITATION_TICK_MS = 200;
export const ANSWER_WAIT_MS = 6000;
export const WORDLESS_VOICE_LIMIT_MS = 6000;

const AGENDA_HANDOFF_REQUEST_PATTERN = /次の議題|次に進|次へ|次の話題|次の項目/;
const AGENDA_FINISHED_TEXT = '議題は以上です。';
const AGENDA_ITEM_PATTERN = /次の(?:議題|話題|項目)/u;
const AGENDA_MOVE_PATTERN =
  /次の(?:議題|話題|項目)(?:に|へ)(?:進|移)|次に進|次へ|次の(?:議題|話題|項目)(?:を|、)\s*お願い/u;
const AGENDA_QUESTION_PATTERN =
  /何|なに|なん|どれ|どんな|どなた|いつ|教えて|おしえて|聞かせて|ですか|でしたか|でしたっけ|でしょう|[？?]/u;

export const isAgendaHandOffRequest = (utterance: string): boolean => {
  if (!AGENDA_HANDOFF_REQUEST_PATTERN.test(utterance)) return false;

  let hasAgendaItem = false;
  const sentences = utterance.match(/[^。！？!?]+[。！？!?]?/gu) ?? [];
  for (const sentence of sentences) {
    if (AGENDA_MOVE_PATTERN.test(sentence)) return true;
    if (!AGENDA_ITEM_PATTERN.test(sentence)) continue;
    hasAgendaItem = true;
    if (AGENDA_QUESTION_PATTERN.test(sentence)) return false;
  }
  return hasAgendaItem;
};

export const timeAnnouncementText = (minutesLeft: number): string =>
  `お時間まで残り約${minutesLeft}分です。`;

export const isSpeechQuiet = (input: {
  nowMs: number;
  lastSpeechActivityAtMs: number;
  quietMs?: number;
}): boolean =>
  input.nowMs - input.lastSpeechActivityAtMs >=
  (input.quietMs ?? FACILITATION_QUIET_MS);

type QueuedLine = {
  text: string;
  waitsForOwedAnswer: boolean;
  agendaIndex: number | null;
};

export class FacilitationRunUseCase {
  private readonly queue: QueuedLine[] = [];
  private readonly announcedMinutes: number[] = [];
  private greeted = false;
  private closingQueued = false;
  private agendaIndex = 1;
  private lastSpeechActivityAtMs = Number.NEGATIVE_INFINITY;
  private participantSpeechActive = false;
  private voiceEndObserved = false;
  private lastParticipantWordsAtMs = Number.NEGATIVE_INFINITY;
  private answerOwedSinceMs: number | null = null;
  private answerOwedAwaitsVoiceEnd = false;
  private botVoiceActive = false;
  private queueWaitingSinceMs: number | null = null;
  private speaking = false;
  private stopped = false;

  constructor(
    readonly options: {
      config: FacilitatorConfig;
      speak: (text: string) => Promise<void>;
      log: (message: string) => void;
      onSpoken?: (text: string) => void;
      onAgendaAdvanced?: (currentAgendaIndex: number) => void;
    },
  ) {}

  greet = (): string | null => {
    if (this.stopped || this.greeted) return null;
    this.greeted = true;
    return this.options.config.greetingText;
  };

  onSpeechActivity = (atMs: number): void => {
    this.lastSpeechActivityAtMs = Math.max(this.lastSpeechActivityAtMs, atMs);
    this.voiceEndObserved = false;
  };

  onSpeechStarted = (): void => {
    this.participantSpeechActive = true;
    this.voiceEndObserved = false;
  };

  onSpeechEnded = (atMs: number): void => {
    this.participantSpeechActive = false;
    this.lastSpeechActivityAtMs = Math.max(this.lastSpeechActivityAtMs, atMs);
    this.voiceEndObserved = true;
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

  onBotVoiceEnded = (): void => {
    this.botVoiceActive = false;
  };

  onUtterance = (utterance: string): void => {
    if (this.stopped || !isAgendaHandOffRequest(utterance)) return;
    if (!this.participantSpeechActive && !this.voiceEndObserved)
      this.lastSpeechActivityAtMs = Number.NEGATIVE_INFINITY;
    const item = this.options.config.agenda[this.agendaIndex];
    if (item === undefined) {
      this.queueReply(AGENDA_FINISHED_TEXT);
      return;
    }
    this.agendaIndex += 1;
    this.queueReply(item.handOffText, this.agendaIndex);
  };

  tick = async (nowMs: number): Promise<void> => {
    if (this.stopped) return;
    for (const minutes of decideTimeAnnouncements({
      config: this.options.config,
      nowMs,
      alreadyAnnouncedMinutes: this.announcedMinutes,
    })) {
      this.announcedMinutes.push(minutes);
      this.queueAnnouncement(timeAnnouncementText(minutes));
    }
    if (!this.closingQueued && nowMs >= this.options.config.meetingEndAtMs) {
      this.closingQueued = true;
      this.queueAnnouncement(this.options.config.closingText);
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
  ): void => {
    const firstAnnouncement = this.queue.findIndex(
      (line) => line.waitsForOwedAnswer,
    );
    this.queue.splice(
      firstAnnouncement === -1 ? this.queue.length : firstAnnouncement,
      0,
      { text, waitsForOwedAnswer: false, agendaIndex },
    );
  };

  private queueAnnouncement = (text: string): void => {
    this.queue.push({ text, waitsForOwedAnswer: true, agendaIndex: null });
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
    const quietMs = line.waitsForOwedAnswer
      ? FACILITATION_QUIET_MS
      : REPLY_QUIET_MS;
    if (this.isParticipantHoldingFloor(nowMs, waitingSinceMs, quietMs)) return;
    this.queue.shift();
    if (this.queue.length === 0) this.queueWaitingSinceMs = null;
    const { text } = line;
    this.speaking = true;
    try {
      await this.options.speak(text);
      this.options.onSpoken?.(text);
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
