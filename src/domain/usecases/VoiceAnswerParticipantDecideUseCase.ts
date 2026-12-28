import { VoiceAnswerParticipant } from '../entities/VoiceAnswerParticipant';

export type VoiceCaptionRow = {
  speaker: string | null;
  text: string;
  atMs: number;
};

export type VoiceAnswerParticipantDecision = {
  participant: VoiceAnswerParticipant;
  speakerName: string | null;
};

const normalizeForMatch = (text: string): string =>
  text
    .normalize('NFKC')
    .replace(/[\s、。,.!！?？]/g, '')
    .toLowerCase();

const CAPTION_TWIN_WINDOW_MS = 2000;

const hasSpeakerName = (speaker: string | null): speaker is string =>
  speaker !== null && normalizeForMatch(speaker) !== '';

const rowCarriesAnswer = (rowText: string, answer: string): boolean =>
  rowText !== '' &&
  (rowText.includes(answer) ||
    (answer.includes(rowText) && rowText.length >= 2));

export class VoiceAnswerParticipantDecideUseCase {
  run = (input: {
    utterance: string;
    captionRows: VoiceCaptionRow[];
    fromMs: number;
    toMs: number;
    internalSpeakerNames: string[];
    externalSpeakerNames: string[];
  }): VoiceAnswerParticipantDecision => {
    const unidentified: VoiceAnswerParticipantDecision = {
      participant: 'unidentified',
      speakerName: null,
    };
    const answer = normalizeForMatch(input.utterance);
    if (answer === '') return unidentified;
    const matched = input.captionRows.filter(
      (row) =>
        row.atMs >= input.fromMs &&
        row.atMs <= input.toMs &&
        rowCarriesAnswer(normalizeForMatch(row.text), answer),
    );
    if (matched.length === 0) return unidentified;
    const rowsForSpeakerDecision = matched.filter(
      (row) =>
        hasSpeakerName(row.speaker) ||
        !matched.some(
          (twin) =>
            hasSpeakerName(twin.speaker) &&
            Math.abs(twin.atMs - row.atMs) <= CAPTION_TWIN_WINDOW_MS &&
            normalizeForMatch(twin.text) === normalizeForMatch(row.text),
        ),
    );
    if (!rowsForSpeakerDecision.every((row) => hasSpeakerName(row.speaker))) {
      return unidentified;
    }
    const speakers = new Set(
      rowsForSpeakerDecision.map((row) => normalizeForMatch(row.speaker ?? '')),
    );
    if (speakers.size !== 1) return unidentified;
    const speakerName = rowsForSpeakerDecision[0].speaker;
    if (!hasSpeakerName(speakerName)) return unidentified;
    const key = normalizeForMatch(speakerName);
    const isInternal = input.internalSpeakerNames.some(
      (name) => normalizeForMatch(name) === key,
    );
    const isExternal = input.externalSpeakerNames.some(
      (name) => normalizeForMatch(name) === key,
    );
    if (isInternal === isExternal) return unidentified;
    return {
      participant: isInternal ? 'internal' : 'external',
      speakerName,
    };
  };
}
