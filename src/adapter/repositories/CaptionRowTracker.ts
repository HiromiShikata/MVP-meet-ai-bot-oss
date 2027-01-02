export type CaptionRow = { speaker: string | null; text: string };

type CaptionRowState = CaptionRow & {
  lastChangedAt: number;
  returned: boolean;
  finalizedText: string | null;
  supersededText: string | null;
};

export class CaptionRowTracker {
  private states: CaptionRowState[] = [];

  constructor(readonly stableMs: number) {}

  observe = (rows: CaptionRow[], nowMs: number): CaptionRow[] => {
    const claimed = new Set<number>();
    const matches = new Map<number, number>();
    const sameSpeaker = (left: CaptionRow, right: CaptionRow): boolean =>
      left.speaker === right.speaker;
    const continuation = (left: string, right: string): boolean => {
      const normalizedLeft = left.replace(/\s+/g, ' ').trim();
      const normalizedRight = right.replace(/\s+/g, ' ').trim();
      return normalizedRight.startsWith(normalizedLeft);
    };

    rows.forEach((row, rowIndex) => {
      const stateIndex = this.states.findIndex(
        (state, index) =>
          !claimed.has(index) &&
          sameSpeaker(state, row) &&
          state.text === row.text,
      );
      if (stateIndex >= 0) {
        claimed.add(stateIndex);
        matches.set(rowIndex, stateIndex);
      }
    });
    rows.forEach((row, rowIndex) => {
      if (matches.has(rowIndex)) {
        return;
      }
      const stateIndex = this.states.reduce<number | undefined>(
        (longestIndex, state, index) => {
          const normalizedStateText = state.text.replace(/\s+/g, ' ').trim();
          const normalizedRowText = row.text.replace(/\s+/g, ' ').trim();
          if (
            claimed.has(index) ||
            !sameSpeaker(state, row) ||
            (!continuation(state.text, row.text) &&
              !continuation(row.text, state.text))
          ) {
            return longestIndex;
          }
          if (
            normalizedRowText.length < normalizedStateText.length &&
            state.returned
          ) {
            return longestIndex;
          }
          if (
            longestIndex === undefined ||
            state.text.length > this.states[longestIndex].text.length
          ) {
            return index;
          }
          return longestIndex;
        },
        undefined,
      );
      if (stateIndex !== undefined) {
        claimed.add(stateIndex);
        matches.set(rowIndex, stateIndex);
      }
    });

    const returned: CaptionRow[] = [];
    rows.forEach((row, rowIndex) => {
      const stateIndex = matches.get(rowIndex);
      if (stateIndex === undefined) {
        this.states.push({
          ...row,
          lastChangedAt: nowMs,
          returned: false,
          finalizedText: null,
          supersededText: null,
        });
        claimed.add(this.states.length - 1);
        return;
      }
      const state = this.states[stateIndex];
      if (state.text !== row.text) {
        const previousText = state.text;
        const isCorrection = continuation(row.text, previousText);
        if (isCorrection && !state.returned) {
          state.supersededText = previousText;
        }
        state.text = row.text;
        state.lastChangedAt = nowMs;
        state.returned = false;
        if (isCorrection) {
          state.finalizedText = null;
        }
      }
    });

    this.states = this.states.filter((state, stateIndex) => {
      if (claimed.has(stateIndex)) {
        return true;
      }
      if (!state.returned && state.text.trim() !== '') {
        returned.push({ speaker: state.speaker, text: state.text.trim() });
      }
      return false;
    });
    for (const state of this.states) {
      if (
        !state.returned &&
        nowMs - state.lastChangedAt >= this.stableMs &&
        state.text.trim() !== ''
      ) {
        const text = this.textAfterFinalizedPrefix(state);
        if (text !== '') {
          returned.push({ speaker: state.speaker, text });
        }
        state.finalizedText = state.text.trim();
        state.returned = true;
      } else if (state.returned && state.supersededText) {
        returned.push({ speaker: state.speaker, text: state.supersededText });
        state.supersededText = null;
      }
    }
    return returned;
  };

  unfinalizedRows = (changedSinceMs: number): CaptionRow[] =>
    this.states
      .filter(
        (state) => !state.returned && state.lastChangedAt >= changedSinceMs,
      )
      .map((state) => ({
        speaker: state.speaker,
        text: this.textAfterFinalizedPrefix(state),
      }))
      .filter((row) => row.text !== '');

  private textAfterFinalizedPrefix = (state: CaptionRowState): string => {
    const trimmedText = state.text.trim();
    const normalizedText = trimmedText.replace(/\s+/g, ' ');
    const normalizedFinalizedText = state.finalizedText
      ?.replace(/\s+/g, ' ')
      .trim();
    const matchedPrefixEndIndex = (
      originalText: string,
      normalizedPrefix: string,
    ): number => {
      let originalIndex = 0;
      for (
        let prefixIndex = 0;
        prefixIndex < normalizedPrefix.length;
        prefixIndex += 1
      ) {
        const prefixCharacter = normalizedPrefix[prefixIndex];
        if (prefixCharacter === ' ') {
          while (/\s/.test(originalText[originalIndex] ?? '')) {
            originalIndex += 1;
          }
        } else {
          originalIndex += 1;
        }
      }
      return originalIndex;
    };
    const matchedPrefixLength = normalizedFinalizedText
      ? matchedPrefixEndIndex(trimmedText, normalizedFinalizedText)
      : 0;
    const finalizedPrefixEndsWithSurrogatePair = normalizedFinalizedText
      ? /[\uD800-\uDBFF][\uDC00-\uDFFF]$/.test(normalizedFinalizedText)
      : false;
    let cutIndex = matchedPrefixLength;
    if (
      state.finalizedText?.trim().length !== matchedPrefixLength ||
      finalizedPrefixEndsWithSurrogatePair
    ) {
      while (/\s/.test(trimmedText[cutIndex] ?? '')) {
        cutIndex += 1;
      }
    }
    return normalizedFinalizedText &&
      normalizedText.startsWith(normalizedFinalizedText)
      ? trimmedText.slice(cutIndex)
      : trimmedText;
  };
}
