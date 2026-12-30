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
  voiced: boolean;
  voiceStoppedAtMs: number | null;
  closed: boolean;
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
  lastVoiceStartedAtMs: number | null;
  lastVoicedUtterance: Utterance | null;
  stream: TranscriptStream | null;
};

const FRAME_OFF_DELAY_MS = 700;
const PAUSE_JOIN_MS = 1500;
const TRAILING_BOT_TEXT_MS = 500;
const LATE_TEXT_WAIT_MS = 2500;
const VOICE_WAIT_MS = 4000;
const VOICELESS_CONTINUATION_MS = 3000;

const createSpeakerState = (): SpeakerState => ({
  frameLit: false,
  frameOffTimer: null,
  lastVoiceStartedAtMs: null,
  lastVoicedUtterance: null,
  stream: null,
});

const SENTENCE_END_PATTERN = /[。．！？!?]$/u;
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
      for (const utterance of this.utterances) utterance.closed = true;
      this.writeClosedUtterances();
    });
    await this.eventChain;
    await this.appendChain;
  };

  private enqueue = (task: () => Promise<void>): void => {
    this.eventChain = this.eventChain.then(task);
  };

  private noteVoiceStarted = async (speech: VoiceSpeech): Promise<void> => {
    const role = speech.speakerRole;
    const speaker = this.speakers[role];
    const startedAtMs = speech.startedAtMs;
    if (speaker.frameOffTimer !== null) clearTimeout(speaker.frameOffTimer);
    speaker.frameOffTimer = null;
    speaker.frameLit = true;
    speaker.lastVoiceStartedAtMs = startedAtMs;
    const waiting = [...this.utterances]
      .reverse()
      .find(
        (utterance) =>
          utterance.speakerRole === role &&
          !utterance.voiced &&
          !utterance.closed,
      );
    const previous = speaker.lastVoicedUtterance;
    const joined =
      previous !== null && this.continuesAfterPause(previous, startedAtMs)
        ? previous
        : null;
    const utterance =
      joined ?? waiting ?? this.openUtterance(role, startedAtMs);
    this.stopCloseTimer(utterance);
    utterance.voiceStoppedAtMs = null;
    if (waiting !== undefined && waiting !== utterance)
      this.moveParts(waiting, utterance);
    if (!utterance.voiced) {
      utterance.voiced = true;
      utterance.startedAtMs = startedAtMs;
    }
    speaker.lastVoicedUtterance = utterance;
    if (waiting !== undefined && role === 'bot')
      await this.showCaption(utterance);
    await this.refreshFrame();
  };

  private noteVoiceStopped = (speech: VoiceSpeech): void => {
    const speaker = this.speakers[speech.speakerRole];
    if (speaker.frameOffTimer !== null) clearTimeout(speaker.frameOffTimer);
    speaker.frameOffTimer = setTimeout(() => {
      speaker.frameOffTimer = null;
      speaker.frameLit = false;
      this.enqueue(this.refreshFrame);
    }, FRAME_OFF_DELAY_MS);
    const utterance = speaker.lastVoicedUtterance;
    if (
      utterance === null ||
      utterance.closed ||
      utterance.voiceStoppedAtMs !== null
    )
      return;
    utterance.voiceStoppedAtMs = speech.startedAtMs;
    this.closeAfter(utterance, LATE_TEXT_WAIT_MS);
  };

  private continuesAfterPause = (
    previous: Utterance,
    startedAtMs: number,
  ): boolean => {
    if (
      previous.closed ||
      previous.voiceStoppedAtMs === null ||
      startedAtMs - previous.voiceStoppedAtMs > PAUSE_JOIN_MS
    )
      return false;
    const otherRole = previous.speakerRole === 'bot' ? 'participant' : 'bot';
    const otherStartedAtMs = this.speakers[otherRole].lastVoiceStartedAtMs;
    return (
      otherStartedAtMs === null ||
      otherStartedAtMs <= previous.voiceStoppedAtMs ||
      !SENTENCE_END_PATTERN.test(this.utteranceText(previous))
    );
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
    const role = speech.speakerRole;
    const speaker = this.speakers[role];
    const text = speech.text.trim();
    const stream = speaker.stream;
    const continued =
      stream !== null &&
      (stream.speechId === speech.speechId || text.startsWith(stream.text))
        ? stream
        : null;
    const utterance =
      this.voicedUtteranceFor(speech, continued, arrivedAtMs) ??
      this.voicelessUtteranceFor(speech, speakerName, continued);
    utterance.speakerName = speakerName;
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
    part.text = text.slice(offset);
    speaker.stream = speech.completed
      ? null
      : { speechId: speech.speechId, text, utterance, part, offset };
    if (speech.completed) this.completedSpeechIds.add(speech.speechId);
    if (!utterance.voiced) this.closeAfter(utterance, VOICE_WAIT_MS);
    else if (
      utterance.voiceStoppedAtMs !== null &&
      !SENTENCE_END_PATTERN.test(this.utteranceText(utterance))
    )
      this.closeAfter(utterance, LATE_TEXT_WAIT_MS);
    if (role === 'participant' && !this.speakers.bot.frameLit)
      await this.showCaption(utterance);
    if (role === 'bot' && utterance.voiced) await this.showCaption(utterance);
    await this.refreshFrame();
  };

  private voicedUtteranceFor = (
    speech: VoiceSpeech,
    continued: TranscriptStream | null,
    arrivedAtMs: number,
  ): Utterance | null => {
    const latest = this.speakers[speech.speakerRole].lastVoicedUtterance;
    if (latest === null || latest.closed) return null;
    if (speech.speakerRole === 'participant') return latest;
    if (latest.voiceStoppedAtMs === null) return latest;
    return continued?.utterance === latest &&
      arrivedAtMs - latest.voiceStoppedAtMs <= TRAILING_BOT_TEXT_MS
      ? latest
      : null;
  };

  private voicelessUtteranceFor = (
    speech: VoiceSpeech,
    speakerName: string,
    continued: TranscriptStream | null,
  ): Utterance => {
    const latest = this.utterances.at(-1);
    if (
      latest !== undefined &&
      !latest.voiced &&
      latest.speakerRole === speech.speakerRole &&
      (continued?.utterance === latest ||
        (latest.speakerName === speakerName &&
          speech.startedAtMs - latest.startedAtMs <=
            VOICELESS_CONTINUATION_MS &&
          !SENTENCE_END_PATTERN.test(this.utteranceText(latest)) &&
          this.utteranceText(latest) !== speech.text.trim()))
    )
      return latest;
    return this.openUtterance(speech.speakerRole, speech.startedAtMs);
  };

  private openUtterance = (
    speakerRole: VoiceSpeakerRole,
    startedAtMs: number,
  ): Utterance => {
    const utterance: Utterance = {
      speakerRole,
      speakerName:
        speakerRole === 'bot'
          ? this.options.botSpeakerName
          : (this.lastParticipantSpeakerName ?? '参加者'),
      parts: [],
      startedAtMs,
      voiced: false,
      voiceStoppedAtMs: null,
      closed: false,
      captionAllowed: true,
      closeTimer: null,
    };
    this.utterances.push(utterance);
    return utterance;
  };

  private moveParts = (from: Utterance, to: Utterance): void => {
    this.stopCloseTimer(from);
    to.parts.push(...from.parts);
    to.speakerName = from.speakerName;
    const stream = this.speakers[from.speakerRole].stream;
    if (stream?.utterance === from) stream.utterance = to;
    this.utterances.splice(this.utterances.indexOf(from), 1);
  };

  private closeAfter = (utterance: Utterance, delayMs: number): void => {
    this.stopCloseTimer(utterance);
    utterance.closeTimer = setTimeout(() => {
      this.enqueue(async () => {
        utterance.closed = true;
        this.writeClosedUtterances();
      });
    }, delayMs);
  };

  private stopCloseTimer = (utterance: Utterance): void => {
    if (utterance.closeTimer !== null) clearTimeout(utterance.closeTimer);
    utterance.closeTimer = null;
    utterance.closed = false;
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
    this.utterances.sort((a, b) => a.startedAtMs - b.startedAtMs);
    while (this.utterances[0]?.closed === true) {
      const [utterance] = this.utterances.splice(0, 1);
      this.writeEntry({
        speakerName: utterance.speakerName,
        speakerRole: utterance.speakerRole,
        atMs: utterance.startedAtMs,
        recordingOffsetMs: null,
        text: this.utteranceText(utterance),
      });
    }
  };

  private utteranceText = (utterance: Utterance): string =>
    utterance.parts.map((part) => part.text).join('');

  private showCaption = async (utterance: Utterance): Promise<void> => {
    const text = this.utteranceText(utterance).replace(/^[\p{P}\s]+/u, '');
    if (text === '' || !utterance.captionAllowed) return;
    await this.options.screen?.showCaption({
      speakerName: utterance.speakerName,
      text,
    });
  };

  private refreshFrame = async (): Promise<void> => {
    let speakerName: string | null = null;
    if (this.speakers.bot.frameLit) speakerName = this.options.botSpeakerName;
    else if (this.speakers.participant.frameLit)
      speakerName = await this.participantSpeakerName(null);
    if (speakerName === this.shownSpeakerName) return;
    this.shownSpeakerName = speakerName;
    await this.options.screen?.showActiveSpeaker(speakerName);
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
