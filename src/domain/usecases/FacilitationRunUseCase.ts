import { FacilitatorConfig } from '../entities/FacilitatorConfig';
import { decideTimeAnnouncements } from './FacilitatorTimeAnnouncementDecideUseCase';

export const FACILITATION_QUIET_MS = 3000;

const AGENDA_HANDOFF_REQUEST_PATTERN = /次の議題|次に進|次へ|次の話題|次の項目/;

export const isAgendaHandOffRequest = (utterance: string): boolean =>
  AGENDA_HANDOFF_REQUEST_PATTERN.test(utterance);

export const timeAnnouncementText = (minutesLeft: number): string =>
  `お時間まで残り約${minutesLeft}分です。`;

export const isSpeechQuiet = (input: {
  nowMs: number;
  lastSpeechActivityAtMs: number;
}): boolean =>
  input.nowMs - input.lastSpeechActivityAtMs >= FACILITATION_QUIET_MS;

export class FacilitationRunUseCase {
  private readonly queue: string[] = [];
  private readonly announcedMinutes: number[] = [];
  private greeted = false;
  private closingQueued = false;
  private agendaIndex = 0;
  private lastSpeechActivityAtMs = Number.NEGATIVE_INFINITY;
  private speaking = false;
  private stopped = false;

  constructor(
    readonly options: {
      config: FacilitatorConfig;
      speak: (text: string) => Promise<void>;
      log: (message: string) => void;
    },
  ) {}

  greet = (): string | null => {
    if (this.stopped || this.greeted) return null;
    this.greeted = true;
    return this.options.config.greetingText;
  };

  onSpeechActivity = (atMs: number): void => {
    this.lastSpeechActivityAtMs = atMs;
  };

  onUtterance = (utterance: string): void => {
    if (this.stopped || !isAgendaHandOffRequest(utterance)) return;
    const item = this.options.config.agenda[this.agendaIndex];
    if (item === undefined) return;
    this.agendaIndex += 1;
    this.queue.push(item.handOffText);
  };

  tick = async (nowMs: number): Promise<void> => {
    if (this.stopped) return;
    for (const minutes of decideTimeAnnouncements({
      config: this.options.config,
      nowMs,
      alreadyAnnouncedMinutes: this.announcedMinutes,
    })) {
      this.announcedMinutes.push(minutes);
      this.queue.push(timeAnnouncementText(minutes));
    }
    if (!this.closingQueued && nowMs >= this.options.config.meetingEndAtMs) {
      this.closingQueued = true;
      this.queue.push(this.options.config.closingText);
    }
    await this.flush(nowMs);
  };

  stop = (): void => {
    this.stopped = true;
    this.queue.length = 0;
  };

  private flush = async (nowMs: number): Promise<void> => {
    if (this.speaking || this.queue.length === 0) return;
    if (
      !isSpeechQuiet({
        nowMs,
        lastSpeechActivityAtMs: this.lastSpeechActivityAtMs,
      })
    )
      return;
    const text = this.queue.shift();
    if (text === undefined) return;
    this.speaking = true;
    try {
      await this.options.speak(text);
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
