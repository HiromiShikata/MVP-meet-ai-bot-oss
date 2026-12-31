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

const MAX_NAME_MATCH_SEARCH_STEPS = 1024;

type PreparedName = {
  compact: string;
  characterMultiset: string;
  wordLengthMultiset: string;
  sortedWords: string;
  words: string[];
};

const prepareName = (name: string): PreparedName => {
  const words = name
    .normalize('NFKC')
    .toLowerCase()
    .trim()
    .split(/\s+/)
    .filter((word) => word !== '')
    .sort((left, right) => right.length - left.length);
  const compact = words.join('');
  return {
    compact,
    characterMultiset: [...compact].sort().join(''),
    wordLengthMultiset: words
      .map((word) => word.length)
      .sort((left, right) => left - right)
      .join(','),
    sortedWords: JSON.stringify(words.slice().sort()),
    words,
  };
};

const canSpellCompactName = (compact: string, words: string[]): boolean => {
  const failedStates = new Set<bigint>();
  const allWordsMask = (1n << BigInt(words.length)) - 1n;
  let searchSteps = 0;

  const search = (offset: number, usedMask: bigint): boolean => {
    if (offset === compact.length) return usedMask === allWordsMask;
    if (usedMask === allWordsMask || searchSteps >= MAX_NAME_MATCH_SEARCH_STEPS)
      return false;
    const state = (usedMask << 32n) | BigInt(offset);
    if (failedStates.has(state)) return false;
    searchSteps += 1;

    let previousWord = '';
    for (let index = 0; index < words.length; index += 1) {
      const word = words[index];
      if (
        (usedMask & (1n << BigInt(index))) !== 0n ||
        word === previousWord ||
        !compact.startsWith(word, offset)
      )
        continue;
      previousWord = word;
      if (search(offset + word.length, usedMask | (1n << BigInt(index))))
        return true;
    }
    failedStates.add(state);
    return false;
  };

  return search(0, 0n);
};

class NameMatchCache {
  private readonly prepared = new Map<string, PreparedName>();
  private readonly matches = new WeakMap<
    PreparedName,
    WeakMap<PreparedName, boolean>
  >();

  match = (left: string, right: string): boolean => {
    const leftName = this.get(left);
    const rightName = this.get(right);
    let rightMatches = this.matches.get(leftName);
    if (rightMatches?.has(rightName)) return rightMatches.get(rightName)!;
    const result =
      leftName.compact !== '' &&
      rightName.compact !== '' &&
      leftName.compact.length === rightName.compact.length &&
      leftName.characterMultiset === rightName.characterMultiset &&
      (leftName.sortedWords === rightName.sortedWords ||
        leftName.wordLengthMultiset !== rightName.wordLengthMultiset) &&
      (leftName.sortedWords === rightName.sortedWords ||
        canSpellCompactName(leftName.compact, rightName.words) ||
        canSpellCompactName(rightName.compact, leftName.words));
    if (!rightMatches) {
      rightMatches = new WeakMap();
      this.matches.set(leftName, rightMatches);
    }
    rightMatches.set(rightName, result);
    return result;
  };

  private get = (name: string): PreparedName => {
    const existing = this.prepared.get(name);
    if (existing) return existing;
    const prepared = prepareName(name);
    this.prepared.set(name, prepared);
    return prepared;
  };
}

export const namesMatch = (left: string, right: string): boolean =>
  new NameMatchCache().match(left, right);

const internalGuestNamesMatchDifferentParticipants = (
  internalGuestNames: string[][],
  participantNames: string[],
  namesMatchInDecision: NameMatchCache,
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
          namesMatchInDecision.match(
            guestName,
            availableParticipants[participantIndex],
          ),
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
  const namesMatchInDecision = new NameMatchCache();
  const participants: string[] = [];
  for (const name of input.participantNames) {
    if (
      normalizeForMatch(name) !== '' &&
      !participants.some((participant) =>
        namesMatchInDecision.match(participant, name),
      )
    )
      participants.push(name);
  }
  if (participants.length === 1) return participants[0];
  if (participants.length < 2) return null;
  const activeNames = participants.filter((participant) =>
    input.activeSpeakerNames.some((name) =>
      namesMatchInDecision.match(name, participant),
    ),
  );
  if (activeNames.length === 1) return activeNames[0];
  if (
    input.captionSpeakerName !== null &&
    participants.some((name) =>
      namesMatchInDecision.match(name, input.captionSpeakerName!),
    )
  )
    return (
      participants.find((name) =>
        namesMatchInDecision.match(name, input.captionSpeakerName!),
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
  const namesMatchInDecision = new NameMatchCache();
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
    namesMatchInDecision.match(name, input.speakerName as string),
  );
  const isExternal =
    canJudgeExternal &&
    input.externalSpeakerNames.some((name) =>
      namesMatchInDecision.match(name, input.speakerName as string),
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
        !internalNames.some((internalName) =>
          namesMatchInDecision.match(name, internalName),
        ),
    ).length;
    if (
      internalGuestNamesMatchDifferentParticipants(
        input.internalGuestNames,
        input.otherParticipantNames,
        namesMatchInDecision,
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
