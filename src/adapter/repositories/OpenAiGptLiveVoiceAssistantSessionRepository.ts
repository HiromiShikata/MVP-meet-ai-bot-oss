import { randomUUID } from 'node:crypto';
import {
  VoiceAssistantSessionRepository,
  VoiceConsentReplyEvent,
  VoiceUtterance,
} from '../../domain/usecases/adapter-interfaces/VoiceAssistantSessionRepository';
import { GptLiveAudioTransport } from './GptLiveAudioTransport';

export const OPENAI_LIVE_SESSIONS_URL =
  'https://api.openai.com/v1/live/sessions';
export const GPT_LIVE_MODEL = 'gpt-live-1.2';
export const TRANSCRIPT_SETTLE_MS = 1500;

export const buildLiveSessionRequestBody = (input: {
  sdpOffer: string;
  instructions: string;
}): string =>
  JSON.stringify({
    session: {
      model: GPT_LIVE_MODEL,
      instructions: input.instructions,
      delegation: { type: 'client' },
    },
    transport: { type: 'webrtc', sdp: input.sdpOffer },
  });

const REFUSAL_PATTERN =
  /いいえ|いや|だめ|ダメ|駄目|不可|拒否|録画しな|やめ|しないで|嫌|困|勘弁|遠慮|避け|できません|無理|\bno\b|nope/i;
const HESITATION_PATTERN =
  /待って|ちょっと|どうでしょう|わかりません|分かりません|考え/;
const CONSENT_PATTERN =
  /はい|いいよ|いいです|よいです|良いです|よろしい|どうぞ|お願いします|オーケー|おーけー|\bok\b|okay|大丈夫|問題ない|了解|いいと思/i;

const PERMISSION_WORDS = [
  'はい',
  'ええ',
  'うん',
  'オーケー',
  'おーけー',
  'okay',
  'ok',
  '了解',
  '録画',
  '録音',
  '文字起こし',
  '議事録',
  '作成',
  '作って',
  'して',
  'してもらって',
  'してください',
  'してもいい',
  'してもいいです',
  'してもいいですよ',
  'してもらえ',
  'もいい',
  'もいいです',
  'もいいですよ',
  'いいですよ',
  'いいです',
  'いいよ',
  'いい',
  'よいです',
  '良いです',
  'よろしい',
  'どうぞ',
  'お願いします',
  '大丈夫',
  '問題ない',
  'です',
  'ですよ',
  'ます',
  'ください',
  'よ',
  'ね',
  'の',
  'は',
  'を',
  'も',
  'で',
  'ので',
  'して大丈夫',
  'します',
  'OK',
].sort((a, b) => b.length - a.length);

const isPermissionOnly = (text: string): boolean => {
  let rest = text.toLowerCase();
  for (const word of PERMISSION_WORDS) {
    rest = rest.split(word.toLowerCase()).join('');
  }
  return rest === '';
};

export const classifyConsentUtterance = (
  utterance: string,
): 'ok' | 'refused' | 'unclear' => {
  const text = utterance.replace(/[\s、。,.!！?？]/g, '');
  if (text === '') return 'unclear';
  const refusal = REFUSAL_PATTERN.test(text);
  const consent = CONSENT_PATTERN.test(text);
  if (refusal) return consent ? 'unclear' : 'refused';
  if (HESITATION_PATTERN.test(text)) return 'unclear';
  if (consent && isPermissionOnly(text)) return 'ok';
  return 'unclear';
};

export class OpenAiGptLiveVoiceAssistantSessionRepository implements VoiceAssistantSessionRepository {
  private started: (() => void) | null = null;
  private ended: (() => void) | null = null;
  private closed = false;
  private openHandlerRegistered = false;
  private pendingReplies: VoiceConsentReplyEvent[] = [];
  private waitingReply: ((reply: VoiceConsentReplyEvent) => void) | null = null;
  private collecting = false;
  private transcriptBuffer = '';
  private utteranceListener: ((event: VoiceUtterance) => void) | null = null;
  private speechActivityListener: (() => void) | null = null;
  private settleTimer: ReturnType<typeof setTimeout> | null = null;
  private closePromise: Promise<void> | null = null;
  constructor(
    readonly options: {
      fetch: typeof fetch;
      readApiKey: () => string | undefined;
      transport: GptLiveAudioTransport;
      logError: (message: string) => void;
      recordEvent?: (event: Record<string, unknown>) => void;
    },
  ) {}

  open = (input: { instructions: string }): Promise<void> => {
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
  }): Promise<void> => {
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

  speak = async (text: string): Promise<void> => {
    this.options.transport.sendEvent({
      type: 'session.instructions.append',
      event_id: randomUUID(),
      delegation_id: null,
      content: '次の質問を今すぐ一度だけ読み上げてください：' + text,
    });
  };

  waitForConsentReply = (
    timeoutMs: number,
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
      const queued = this.pendingReplies.shift();
      if (queued) {
        finish(queued);
        return;
      }
      this.collecting = true;
      this.waitingReply = finish;
    });
  billedSeconds = (): number => this.options.transport.billedSeconds();
  close = (): Promise<void> => (this.closePromise ??= this.shutdown());

  private shutdown = async (): Promise<void> => {
    try {
      if (this.closed) return;
      this.listen();
      await new Promise<void>((resolve) => {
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
    if (event.type === 'session.closed') {
      this.closed = true;
      this.ended?.();
      return;
    }
    if (this.closed) return;
    if (event.type === 'session.input_transcript.delta')
      this.speechActivityListener?.();
    if (
      event.type === 'session.input_transcript.delta' &&
      (this.collecting || this.utteranceListener !== null) &&
      typeof event.delta === 'string'
    ) {
      this.transcriptBuffer += event.delta;
      this.clearSettleTimer();
      this.settleTimer = setTimeout(
        () => this.settleTranscriptReply(),
        TRANSCRIPT_SETTLE_MS,
      );
    }
  };

  private clearSettleTimer = (): void => {
    if (this.settleTimer !== null) clearTimeout(this.settleTimer);
    this.settleTimer = null;
  };

  listenForUtterances = (handler: (event: VoiceUtterance) => void): void => {
    this.utteranceListener = handler;
  };

  listenForSpeechActivity = (handler: () => void): void => {
    this.speechActivityListener = handler;
  };

  private settleTranscriptReply = (): void => {
    this.settleTimer = null;
    if (!this.collecting && this.utteranceListener === null) return;
    const utterance = this.transcriptBuffer;
    this.transcriptBuffer = '';
    const wasCollecting = this.collecting;
    this.collecting = false;
    this.utteranceListener?.({
      utterance,
      reply: classifyConsentUtterance(utterance),
    });
    if (!wasCollecting) return;
    const reply: VoiceConsentReplyEvent = {
      reply: classifyConsentUtterance(utterance),
      utterance,
      atMs: Date.now(),
    };
    if (this.waitingReply) {
      const waiter = this.waitingReply;
      this.waitingReply = null;
      waiter(reply);
    } else this.pendingReplies.push(reply);
  };
}
