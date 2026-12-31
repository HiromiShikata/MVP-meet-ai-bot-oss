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

const MAX_NAME_MATCH_SEARCH_STEPS = 10000;

const nameWords = (name: string): string[] =>
  name.normalize('NFKC').toLowerCase().trim().split(/\s+/);

const canSpellCompactName = (compact: string, words: string[]): boolean => {
  const failedStates = new Set<string>();
  const used = new Array(words.length).fill(false);
  let searchSteps = 0;

  const search = (offset: number, remainingWords: number): boolean => {
    if (offset === compact.length) return remainingWords === 0;
    if (remainingWords === 0 || searchSteps >= MAX_NAME_MATCH_SEARCH_STEPS)
      return false;
    const state = `${offset}:${used.map((isUsed) => (isUsed ? '1' : '0')).join('')}`;
    if (failedStates.has(state)) return false;
    searchSteps += 1;

    const triedWords = new Set<string>();
    for (let index = 0; index < words.length; index += 1) {
      const word = words[index];
      if (
        used[index] ||
        triedWords.has(word) ||
        !compact.startsWith(word, offset)
      )
        continue;
      triedWords.add(word);
      used[index] = true;
      if (search(offset + word.length, remainingWords - 1)) return true;
      used[index] = false;
    }
    failedStates.add(state);
    return false;
  };

  return search(0, words.length);
};

export const namesMatch = (left: string, right: string): boolean => {
  const leftWords = nameWords(left);
  const rightWords = nameWords(right);
  if (
    (leftWords.length === 1 && leftWords[0] === '') ||
    (rightWords.length === 1 && rightWords[0] === '')
  )
    return false;
  if (leftWords.slice().sort().join('') === rightWords.slice().sort().join(''))
    return true;
  return (
    canSpellCompactName(leftWords.join(''), rightWords) ||
    canSpellCompactName(rightWords.join(''), leftWords)
  );
};

const internalGuestNamesMatchDifferentParticipants = (
  internalGuestNames: string[][],
  participantNames: string[],
): boolean => {
  if (internalGuestNames.length === 0) return false;
  const availableParticipants = participantNames;
  const participantForGuest = new Array<number>(
    availableParticipants.length,
  ).fill(-1);

  const assignGuest = (guestIndex: number, visited: boolean[]): boolean => {
    for (
      let participantIndex = 0;
      participantIndex < availableParticipants.length;
      participantIndex += 1
    ) {
      if (
        visited[participantIndex] ||
        !internalGuestNames[guestIndex].some((guestName) =>
          namesMatch(guestName, availableParticipants[participantIndex]),
        )
      )
        continue;
      visited[participantIndex] = true;
      const assignedGuest = participantForGuest[participantIndex];
      if (assignedGuest === -1 || assignGuest(assignedGuest, visited)) {
        participantForGuest[participantIndex] = guestIndex;
        return true;
      }
    }
    return false;
  };

  for (
    let guestIndex = 0;
    guestIndex < internalGuestNames.length;
    guestIndex += 1
  ) {
    if (
      !assignGuest(
        guestIndex,
        new Array(availableParticipants.length).fill(false),
      )
    )
      return false;
  }
  return true;
};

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
      !participants.some((participant) => namesMatch(participant, name))
    )
      participants.push(name);
  }
  if (participants.length === 1) return participants[0];
  if (participants.length < 2) return null;
  const activeNames = participants.filter((participant) =>
    input.activeSpeakerNames.some((name) => namesMatch(name, participant)),
  );
  if (activeNames.length === 1) return activeNames[0];
  if (
    input.captionSpeakerName !== null &&
    participants.some((name) => namesMatch(name, input.captionSpeakerName!))
  )
    return (
      participants.find((name) =>
        namesMatch(name, input.captionSpeakerName!),
      ) ?? null
    );
  return null;
};

export const decideAnswerParticipant = (input: {
  speakerName: string | null;
  internalSpeakerNames: string[];
  externalSpeakerNames: string[];
  otherParticipantNames?: string[];
  externalGuestCount?: number;
  internalGuestNames?: string[][];
}): VoiceAnswerParticipant => {
  if (input.speakerName === null || normalizeForMatch(input.speakerName) === '')
    return 'unidentified';
  const canJudgeExternal =
    input.externalGuestCount !== undefined &&
    input.internalGuestNames !== undefined;
  const internalNames = [
    ...input.internalSpeakerNames,
    ...(input.internalGuestNames?.flat() ?? []),
  ];
  const isInternal = internalNames.some((name) =>
    namesMatch(name, input.speakerName as string),
  );
  const isExternal =
    canJudgeExternal &&
    input.externalSpeakerNames.some((name) =>
      namesMatch(name, input.speakerName as string),
    );
  if (isExternal && !isInternal) return 'external';
  if (isInternal && !isExternal) return 'internal';
  if (
    !isInternal &&
    input.internalGuestNames !== undefined &&
    input.externalGuestCount !== undefined &&
    input.otherParticipantNames !== undefined
  ) {
    const externalParticipantCount = input.otherParticipantNames.filter(
      (name) =>
        !internalNames.some((internalName) => namesMatch(name, internalName)),
    ).length;
    if (
      internalGuestNamesMatchDifferentParticipants(
        input.internalGuestNames,
        input.otherParticipantNames,
      ) &&
      externalParticipantCount >= 1 &&
      externalParticipantCount <= input.externalGuestCount
    )
      return 'external';
  }
  return 'unidentified';
};

export class VoiceAnswerParticipantDecideUseCase {
  run = (input: {
    utterance: string;
    captionRows: VoiceCaptionRow[];
    fromMs: number;
    toMs: number;
    internalSpeakerNames: string[];
    externalSpeakerNames: string[];
    otherParticipantNames?: string[];
    externalGuestCount?: number;
    internalGuestNames?: string[][];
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
    const participant = decideAnswerParticipant({
      speakerName,
      internalSpeakerNames: input.internalSpeakerNames,
      externalSpeakerNames: input.externalSpeakerNames,
      otherParticipantNames: input.otherParticipantNames,
      externalGuestCount: input.externalGuestCount,
      internalGuestNames: input.internalGuestNames,
    });
    if (participant === 'unidentified') return unidentified;
    return {
      participant,
      speakerName,
    };
  };
}
