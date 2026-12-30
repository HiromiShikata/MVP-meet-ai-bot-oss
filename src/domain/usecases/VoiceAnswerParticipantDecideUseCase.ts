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

export const normalizeForMatch = (text: string): string =>
  text
    .normalize('NFKC')
    .replace(/[\s、。,.!！?？]/g, '')
    .toLowerCase();

const CAPTION_TWIN_WINDOW_MS = 2000;

const hasSpeakerName = (speaker: string | null): speaker is string =>
  speaker !== null && normalizeForMatch(speaker) !== '';

export const rowCarriesAnswer = (rowText: string, answer: string): boolean =>
  rowText !== '' &&
  (rowText.includes(answer) ||
    (answer.includes(rowText) && rowText.length >= 2));

export const decideParticipantSpeakerName = (input: {
  participantNames: string[];
  activeSpeakerNames: string[];
  captionSpeakerName: string | null;
}): string | null => {
  const participants: string[] = [];
  for (const name of input.participantNames) {
    if (
      normalizeForMatch(name) !== '' &&
      !participants.some(
        (participant) =>
          normalizeForMatch(participant) === normalizeForMatch(name),
      )
    )
      participants.push(name);
  }
  if (participants.length === 1) return participants[0];
  if (participants.length < 2) return null;
  const activeNames = participants.filter((participant) =>
    input.activeSpeakerNames.some(
      (name) => normalizeForMatch(name) === normalizeForMatch(participant),
    ),
  );
  if (activeNames.length === 1) return activeNames[0];
  if (
    input.captionSpeakerName !== null &&
    participants.some(
      (name) =>
        normalizeForMatch(name) ===
        normalizeForMatch(input.captionSpeakerName!),
    )
  )
    return (
      participants.find(
        (name) =>
          normalizeForMatch(name) ===
          normalizeForMatch(input.captionSpeakerName!),
      ) ?? null
    );
  return null;
};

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
    const matchedSpeakerKeys = new Set(
      matched
        .filter((row) => hasSpeakerName(row.speaker))
        .map((row) => normalizeForMatch(row.speaker as string)),
    );
    if (matchedSpeakerKeys.size >= 2) return unidentified;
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
    const speakerName = decideParticipantSpeakerName({
      participantNames: rowsForSpeakerDecision
        .map((row) => row.speaker)
        .filter((speaker): speaker is string => speaker !== null),
      activeSpeakerNames: rowsForSpeakerDecision
        .map((row) => row.speaker)
        .filter((speaker): speaker is string => speaker !== null),
      captionSpeakerName: rowsForSpeakerDecision[0]?.speaker ?? null,
    });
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
