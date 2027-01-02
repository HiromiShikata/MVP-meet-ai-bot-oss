import { TranscriptLine } from '../entities/TranscriptLine';
import { VoiceSpeakerRole, VoiceSpeech } from '../entities/VoiceSpeech';
import { ConversationRecorder } from './adapter-interfaces/ConversationRecorder';
import { RecordingScreenPresenter } from './adapter-interfaces/RecordingScreenPresenter';
import { VoiceSessionEventLog } from './adapter-interfaces/VoiceSessionEventLog';
import { appendConversationLogEntry } from './ConversationLogAppendUseCase';
import {
  ConversationLogEntry,
  ConversationLogRepository,
} from './ConversationLogRepository';
import { MeetParticipantDirectory } from './adapter-interfaces/MeetParticipantDirectory';
import { decideParticipantSpeakerName } from './VoiceAnswerParticipantDecideUseCase';

type ConversationRecordOptions = {
  repository: ConversationLogRepository;
  screen: RecordingScreenPresenter | null;
  sessionEventLog: VoiceSessionEventLog | null;
  botSpeakerName: string;
  now: () => number;
  log: (message: string) => void;
  participantDirectory?: MeetParticipantDirectory | null;
};

type UtterancePart = { text: string };

type Utterance = {
  speakerRole: VoiceSpeakerRole;
  speakerName: string;
  parts: UtterancePart[];
  startedAtMs: number;
  lastTextAtMs: number;
  instructedLetterCount: number | null;
  voiced: boolean;
  written: boolean;
  captionAllowed: boolean;
  closeTimer: ReturnType<typeof setTimeout> | null;
};

type TranscriptStream = {
  speechId: string;
  text: string;
  utterance: Utterance;
  part: UtterancePart;
  offset: number;
};

type SpeakerState = {
  frameLit: boolean;
  frameOffTimer: ReturnType<typeof setTimeout> | null;
  voiceOn: boolean;
  unclaimedVoiceStartedAtMs: number | null;
  latest: Utterance | null;
  stream: TranscriptStream | null;
};

const FRAME_OFF_DELAY_MS = 700;
const FINISHED_PARTICIPANT_JOIN_MS = 1500;
const UNFINISHED_PARTICIPANT_JOIN_MS = 4000;
const BOT_LINE_IDLE_MS = 8000;
const INSTRUCTED_LINE_IDLE_MS = 12000;
const VOICE_HOLD_LIMIT_MS = 15000;
const VOICE_HOLD_RECHECK_MS = 500;
const UNCLAIMED_VOICE_LIFETIME_MS = 8000;
const INSTRUCTED_SENTENCE_END_RATIO = 0.8;

const createSpeakerState = (): SpeakerState => ({
  frameLit: false,
  frameOffTimer: null,
  voiceOn: false,
  unclaimedVoiceStartedAtMs: null,
  latest: null,
  stream: null,
});

const countLetters = (text: string): number =>
  Array.from(text.replace(/[\p{P}\s]/gu, '')).length;

const SENTENCE_END_PATTERN = /[。．！？!?]$/u;
const PARTICIPANT_SENTENCE_END_PATTERN =
  /(?:[。．！？!?]|(?:です|ます|ません|でしょう)か?|ください)$/u;
const SENTENCE_CONTINUATION_PATTERN = /^(?:よ(?!ろ)|ね|か|が|の|け)/u;
const JAPANESE_PUNCTUATION_SPACING_PATTERN =
  /([\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}])\s+([\p{P}])/gu;
const PUNCTUATION_JAPANESE_SPACING_PATTERN =
  /([\p{P}])\s+([\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}])/gu;

export class ConversationRecordUseCase implements ConversationRecorder {
  private readonly completedSpeechIds = new Set<string>();
  private readonly captionSpeakers = new Map<string, string>();
  private readonly heldEntries: ConversationLogEntry[] = [];
  private readonly utterances: Utterance[] = [];
  private readonly speakers: Record<VoiceSpeakerRole, SpeakerState> = {
    bot: createSpeakerState(),
    participant: createSpeakerState(),
  };
  private appendChain: Promise<void> = Promise.resolve();
  private eventChain: Promise<void> = Promise.resolve();
  private readonly instructedLetterCounts: number[] = [];
  private participantInterrupted = false;
  private botSpokeSinceParticipant = false;
  private lastWrittenAtMs = 0;
  private shownSpeakerName: string | null = null;
  private recordingStartedAtMs: number | null = null;
  private consentGranted = false;
  private discarded = false;
  private lastParticipantSpeakerName: string | null = null;

  constructor(private readonly options: ConversationRecordOptions) {}

  noteCaption = (line: TranscriptLine): void => {
    if (line.speaker === null || line.speaker.trim() === '') return;
    const speakerName = this.speakerName(line.speaker);
    this.captionSpeakers.set(line.text, speakerName);
  };

  noteSpeech = (speech: VoiceSpeech): void => {
    if (this.discarded) return;
    const arrivedAtMs = this.options.now();
    if (speech.instructed === true) {
      this.enqueue(async () => {
        this.instructedLetterCounts.push(countLetters(speech.text));
        if (this.speakers.bot.latest !== null)
          this.speakers.bot.unclaimedVoiceStartedAtMs = null;
        this.speakers.bot.voiceOn = false;
      });
      return;
    }
    if (speech.text === '') {
      this.enqueue(async () => {
        if (speech.completed) this.noteVoiceStopped(speech);
        else await this.noteVoiceStarted(speech);
      });
      return;
    }
    const speakerNamePromise = this.speechSpeakerName({
      ...speech,
      text: speech.text.trim(),
    });
    this.enqueue(async () => {
      await this.noteText(speech, await speakerNamePromise, arrivedAtMs);
    });
  };

  noteRecordingStarted = (atMs: number): void => {
    this.recordingStartedAtMs = atMs;
  };

  grantConsent = async (): Promise<void> => {
    if (this.discarded || this.consentGranted) return;
    await this.eventChain;
    this.consentGranted = true;
    this.options.sessionEventLog?.allowTranscripts();
    for (const entry of this.heldEntries.splice(0)) this.queueAppend(entry);
    await this.appendChain;
  };

  clearCaption = async (): Promise<void> => {
    await this.eventChain;
    for (const utterance of this.utterances) utterance.captionAllowed = false;
    await this.options.screen?.showCaption({ speakerName: '', text: '' });
  };

  discard = async (): Promise<void> => {
    if (this.discarded) return;
    this.discarded = true;
    this.heldEntries.splice(0);
    await this.eventChain;
    this.stopTimers();
    this.utterances.splice(0);
    this.instructedLetterCounts.splice(0);
    await this.appendChain;
    await this.options.repository.discard();
    await this.options.sessionEventLog?.discardTranscripts();
  };

  flush = async (): Promise<void> => {
    this.enqueue(async () => {
      for (const speaker of Object.values(this.speakers))
        if (speaker.frameOffTimer !== null) speaker.frameLit = false;
      this.stopTimers();
      await this.refreshFrame();
      for (const utterance of this.utterances.splice(0))
        this.writeUtterance(utterance);
    });
    await this.eventChain;
    await this.appendChain;
  };

  private enqueue = (task: () => Promise<void>): void => {
    this.eventChain = this.eventChain.then(task);
  };

  private noteVoiceStarted = async (speech: VoiceSpeech): Promise<void> => {
    const speaker = this.speakers[speech.speakerRole];
    if (speaker.frameOffTimer !== null) clearTimeout(speaker.frameOffTimer);
    speaker.frameOffTimer = null;
    speaker.frameLit = true;
    speaker.voiceOn = true;
    if (speech.speakerRole === 'participant') this.noteParticipantStarted();
    const latest = speaker.latest;
    if (latest !== null && !latest.written && !latest.voiced) {
      latest.voiced = true;
      latest.startedAtMs = speech.startedAtMs;
      if (speech.speakerRole === 'bot') await this.showCaption(latest);
    } else if (latest === null || latest.written || this.isFinished(latest)) {
      speaker.unclaimedVoiceStartedAtMs = speech.startedAtMs;
    }
    await this.refreshFrame();
  };

  private noteVoiceStopped = (speech: VoiceSpeech): void => {
    const speaker = this.speakers[speech.speakerRole];
    speaker.voiceOn = false;
    if (speaker.frameOffTimer !== null) clearTimeout(speaker.frameOffTimer);
    speaker.frameOffTimer = setTimeout(() => {
      speaker.frameOffTimer = null;
      speaker.frameLit = false;
      this.enqueue(this.refreshFrame);
    }, FRAME_OFF_DELAY_MS);
  };

  private noteText = async (
    speech: VoiceSpeech,
    speakerName: string,
    arrivedAtMs: number,
  ): Promise<void> => {
    if (this.completedSpeechIds.has(speech.speechId)) {
      if (speech.completed) return;
      this.completedSpeechIds.delete(speech.speechId);
    }
    const speaker = this.speakers[speech.speakerRole];
    const text = speech.text.trim();
    const stream = speaker.stream;
    const continued =
      stream !== null &&
      (stream.speechId === speech.speechId || text.startsWith(stream.text))
        ? stream
        : null;
    const touched =
      speech.speakerRole === 'bot'
        ? this.appendBotText(speech, continued, arrivedAtMs)
        : [
            this.placeParticipantText(
              speech,
              speakerName,
              continued,
              arrivedAtMs,
            ),
          ];
    if (speech.completed) {
      speaker.stream = null;
      this.completedSpeechIds.add(speech.speechId);
    }
    for (const utterance of touched) {
      if (speech.speakerRole === 'bot') {
        if (utterance.voiced) await this.showCaption(utterance);
      } else if (!this.speakers.bot.frameLit) await this.showCaption(utterance);
    }
    await this.refreshFrame();
  };

  private appendBotText = (
    speech: VoiceSpeech,
    continued: TranscriptStream | null,
    arrivedAtMs: number,
  ): Utterance[] => {
    const { speechId } = speech;
    const text = speech.text.trim();
    const added = text.slice(continued?.text.length ?? 0);
    const speaker = this.speakers.bot;
    const touched = new Set<Utterance>();
    let utterance = speaker.latest;
    let part = continued?.part;
    for (const [index, character] of Array.from(added).entries()) {
      if (
        utterance === null ||
        utterance.written ||
        (countLetters(character) > 0 &&
          this.startsNewBotLine(
            utterance,
            Array.from(added).slice(index).join(''),
          ))
      ) {
        utterance = this.openUtterance(
          'bot',
          continued === null && touched.size === 0
            ? speech.startedAtMs
            : arrivedAtMs,
        );
        utterance.instructedLetterCount =
          this.instructedLetterCounts.shift() ?? null;
        this.participantInterrupted = false;
      }
      if (part === undefined || !utterance.parts.includes(part)) {
        part = { text: '' };
        utterance.parts.push(part);
      }
      part.text += character;
      touched.add(utterance);
    }
    if (utterance === null || part === undefined) return [];
    speaker.stream = { speechId, text, utterance, part, offset: 0 };
    if (touched.size > 0) this.botSpokeSinceParticipant = true;
    for (const line of touched) {
      line.lastTextAtMs = arrivedAtMs;
      this.closeAfter(
        line,
        line.instructedLetterCount !== null && !this.isFinished(line)
          ? INSTRUCTED_LINE_IDLE_MS
          : BOT_LINE_IDLE_MS,
      );
    }
    return [...touched];
  };

  private startsNewBotLine = (
    utterance: Utterance,
    followingText: string,
  ): boolean => {
    const followed =
      this.instructedLetterCounts.length > 0 || this.participantInterrupted;
    const punctuated = SENTENCE_END_PATTERN.test(this.utteranceText(utterance));
    if (utterance.instructedLetterCount === null) return followed && punctuated;
    if (punctuated)
      return this.participantInterrupted || this.isFinished(utterance);
    return (
      followed &&
      this.isFinished(utterance) &&
      !SENTENCE_CONTINUATION_PATTERN.test(followingText)
    );
  };

  private isFinished = (utterance: Utterance): boolean => {
    const text = this.utteranceText(utterance);
    const expected = utterance.instructedLetterCount;
    if (expected === null) return SENTENCE_END_PATTERN.test(text);
    return (
      PARTICIPANT_SENTENCE_END_PATTERN.test(text) &&
      countLetters(text) >= expected * INSTRUCTED_SENTENCE_END_RATIO
    );
  };

  private placeParticipantText = (
    speech: VoiceSpeech,
    speakerName: string,
    continued: TranscriptStream | null,
    arrivedAtMs: number,
  ): Utterance => {
    const speaker = this.speakers.participant;
    const text = speech.text.trim();
    if (continued === null) this.noteParticipantStarted();
    const resumed =
      continued !== null &&
      !continued.utterance.written &&
      (continued.speechId === speech.speechId ||
        this.canContinue(continued.utterance, arrivedAtMs))
        ? continued.utterance
        : null;
    const utterance =
      resumed ??
      this.joinableParticipantLine(speakerName, text, arrivedAtMs) ??
      this.openUtterance('participant', speech.startedAtMs);
    let part = continued?.part;
    let offset = continued?.offset ?? 0;
    if (part === undefined || continued?.utterance !== utterance) {
      offset =
        continued !== null && text.startsWith(continued.text)
          ? continued.text.length
          : 0;
      part = { text: '' };
      utterance.parts.push(part);
    }
    if (part.text !== text.slice(offset)) utterance.lastTextAtMs = arrivedAtMs;
    part.text = text.slice(offset);
    utterance.speakerName = speakerName;
    this.botSpokeSinceParticipant = false;
    speaker.stream = {
      speechId: speech.speechId,
      text,
      utterance,
      part,
      offset,
    };
    this.closeAfter(utterance, UNFINISHED_PARTICIPANT_JOIN_MS);
    return utterance;
  };

  private noteParticipantStarted = (): void => {
    const bot = this.speakers.bot.latest;
    if (
      bot !== null &&
      PARTICIPANT_SENTENCE_END_PATTERN.test(this.utteranceText(bot))
    )
      this.participantInterrupted = true;
  };

  private joinableParticipantLine = (
    speakerName: string,
    text: string,
    arrivedAtMs: number,
  ): Utterance | null => {
    const latest = this.speakers.participant.latest;
    if (
      latest === null ||
      latest.written ||
      latest.speakerName !== speakerName ||
      this.utteranceText(latest) === text
    )
      return null;
    return this.canContinue(latest, arrivedAtMs) ? latest : null;
  };

  private canContinue = (line: Utterance, arrivedAtMs: number): boolean => {
    const finished = PARTICIPANT_SENTENCE_END_PATTERN.test(
      this.utteranceText(line),
    );
    if (finished && this.botSpokeSinceParticipant) return false;
    const elapsedMs = arrivedAtMs - line.lastTextAtMs;
    return finished
      ? elapsedMs < FINISHED_PARTICIPANT_JOIN_MS
      : elapsedMs <= UNFINISHED_PARTICIPANT_JOIN_MS;
  };

  private openUtterance = (
    speakerRole: VoiceSpeakerRole,
    textStartedAtMs: number,
  ): Utterance => {
    const speaker = this.speakers[speakerRole];
    const unclaimed = speaker.unclaimedVoiceStartedAtMs;
    const voiceStartedAtMs =
      unclaimed !== null &&
      this.options.now() - unclaimed <= UNCLAIMED_VOICE_LIFETIME_MS
        ? unclaimed
        : null;
    speaker.unclaimedVoiceStartedAtMs = null;
    const utterance: Utterance = {
      speakerRole,
      speakerName:
        speakerRole === 'bot'
          ? this.options.botSpeakerName
          : (this.lastParticipantSpeakerName ?? '参加者'),
      parts: [],
      startedAtMs: voiceStartedAtMs ?? textStartedAtMs,
      lastTextAtMs: this.options.now(),
      instructedLetterCount: null,
      voiced: voiceStartedAtMs !== null || speaker.voiceOn,
      written: false,
      captionAllowed: true,
      closeTimer: null,
    };
    speaker.latest = utterance;
    this.utterances.push(utterance);
    return utterance;
  };

  private closeAfter = (utterance: Utterance, delayMs: number): void => {
    if (utterance.closeTimer !== null) clearTimeout(utterance.closeTimer);
    utterance.closeTimer = setTimeout(() => {
      this.enqueue(async () => {
        const speaker = this.speakers[utterance.speakerRole];
        if (
          speaker.voiceOn &&
          speaker.latest === utterance &&
          this.options.now() - utterance.lastTextAtMs < VOICE_HOLD_LIMIT_MS
        ) {
          this.closeAfter(utterance, VOICE_HOLD_RECHECK_MS);
          return;
        }
        utterance.closeTimer = null;
        this.writeClosedUtterances();
      });
    }, delayMs);
  };

  private stopTimers = (): void => {
    for (const utterance of this.utterances) {
      if (utterance.closeTimer !== null) clearTimeout(utterance.closeTimer);
      utterance.closeTimer = null;
    }
    for (const speaker of Object.values(this.speakers)) {
      if (speaker.frameOffTimer !== null) clearTimeout(speaker.frameOffTimer);
      speaker.frameOffTimer = null;
    }
  };

  private writeClosedUtterances = (): void => {
    while (this.utterances[0]?.closeTimer === null) {
      const [utterance] = this.utterances.splice(0, 1);
      this.writeUtterance(utterance);
    }
  };

  private writeUtterance = (utterance: Utterance): void => {
    utterance.written = true;
    this.lastWrittenAtMs =
      utterance.speakerRole === 'bot' && utterance.voiced
        ? utterance.startedAtMs
        : Math.max(this.lastWrittenAtMs, utterance.startedAtMs);
    this.writeEntry({
      speakerName: utterance.speakerName,
      speakerRole: utterance.speakerRole,
      atMs: this.lastWrittenAtMs,
      recordingOffsetMs: null,
      text: this.utteranceText(utterance),
    });
  };

  private utteranceText = (utterance: Utterance): string =>
    utterance.parts.map((part) => part.text).join('');

  private showCaption = async (utterance: Utterance): Promise<void> => {
    const text = this.utteranceText(utterance).replace(/^[\p{P}\s]+/u, '');
    if (text === '' || !utterance.captionAllowed) return;
    await this.presentOrLog(
      'caption',
      () =>
        this.options.screen?.showCaption({
          speakerName: utterance.speakerName,
          text,
        }) ?? null,
    );
  };

  private presentOrLog = async (
    presentation: string,
    present: () => Promise<void> | null,
  ): Promise<void> => {
    try {
      await present();
    } catch (error) {
      this.options.log(
        `Failed to show ${presentation} on the meeting screen; recording continues: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  };

  private refreshFrame = async (): Promise<void> => {
    let speakerName: string | null = null;
    if (this.speakers.bot.frameLit) speakerName = this.options.botSpeakerName;
    else if (this.speakers.participant.frameLit)
      speakerName = await this.participantSpeakerName(null);
    if (speakerName === this.shownSpeakerName) return;
    this.shownSpeakerName = speakerName;
    await this.presentOrLog(
      'active speaker',
      () => this.options.screen?.showActiveSpeaker(speakerName) ?? null,
    );
  };

  private writeEntry = (entry: ConversationLogEntry): void => {
    if (this.discarded) return;
    const text = this.normalizeJapaneseSpacing(
      entry.text
        .trim()
        .replace(/^\p{P}+/u, '')
        .trim(),
    );
    if (text === '') return;
    if (this.consentGranted) this.queueAppend({ ...entry, text });
    else this.heldEntries.push({ ...entry, text });
  };

  private normalizeJapaneseSpacing = (text: string): string =>
    text
      .replace(JAPANESE_PUNCTUATION_SPACING_PATTERN, '$1$2')
      .replace(PUNCTUATION_JAPANESE_SPACING_PATTERN, '$1$2');

  private queueAppend = (entry: ConversationLogEntry): void => {
    this.appendChain = this.appendChain.then(async () => {
      await appendConversationLogEntry(
        this.options.repository,
        {
          ...entry,
          startedAtMs: entry.atMs,
          recorderStartedAtMs: this.recordingStartedAtMs,
        },
        null,
      );
    });
  };

  private speechSpeakerName = async (speech: VoiceSpeech): Promise<string> => {
    if (speech.speakerRole === 'bot') return this.options.botSpeakerName;
    const exactSpeaker = this.captionSpeakers.get(speech.text);
    const decidedSpeaker = await this.participantSpeakerName(
      exactSpeaker ?? null,
    );
    if (decidedSpeaker !== null) {
      this.lastParticipantSpeakerName = decidedSpeaker;
      return decidedSpeaker;
    }
    if (this.options.participantDirectory !== undefined)
      return this.lastParticipantSpeakerName ?? '参加者';
    if (exactSpeaker !== undefined) return exactSpeaker;
    for (const [captionText, speakerName] of this.captionSpeakers) {
      if (
        captionText.startsWith(speech.text) ||
        speech.text.startsWith(captionText)
      )
        return speakerName;
    }
    return '参加者';
  };

  private participantSpeakerName = async (
    captionSpeakerName: string | null,
  ): Promise<string | null> => {
    try {
      const participantNames =
        (await this.options.participantDirectory?.listOtherParticipantNames()) ??
        [];
      if (participantNames.length === 1) {
        this.lastParticipantSpeakerName = participantNames[0];
        return participantNames[0];
      }
      const activeSpeakerNames =
        (await this.options.participantDirectory?.listActiveSpeakerNames()) ??
        [];
      return decideParticipantSpeakerName({
        participantNames,
        activeSpeakerNames,
        captionSpeakerName,
      });
    } catch (error) {
      this.options.log(`Participant directory unavailable: ${String(error)}`);
      return this.lastParticipantSpeakerName;
    }
  };

  private speakerName = (speakerName: string): string =>
    speakerName === 'あなた' || speakerName.toLowerCase() === 'you'
      ? this.options.botSpeakerName
      : speakerName;
}
