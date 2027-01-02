import { CaptionRow, CaptionRowTracker } from './CaptionRowTracker';

describe('CaptionRowTracker', () => {
  it('finalizes trimmed non-empty rows after they remain unchanged', () => {
    const tracker = new CaptionRowTracker(100);

    expect(
      tracker.observe([{ speaker: 'Alice', text: '  hello  ' }], 0),
    ).toEqual([]);
    expect(
      tracker.observe([{ speaker: 'Alice', text: '  hello  ' }], 99),
    ).toEqual([]);
    expect(
      tracker.observe([{ speaker: 'Alice', text: '  hello  ' }], 100),
    ).toEqual([{ speaker: 'Alice', text: 'hello' }]);
    expect(
      tracker.observe([{ speaker: 'Alice', text: '  hello  ' }], 200),
    ).toEqual([]);
    expect(tracker.observe([{ speaker: 'Alice', text: '   ' }], 300)).toEqual(
      [],
    );
  });

  it('returns the same text again after the earlier row leaves the screen', () => {
    const tracker = new CaptionRowTracker(100);
    const row = { speaker: 'Alice', text: 'same words' };

    expect(tracker.observe([row], 0)).toEqual([]);
    expect(tracker.observe([], 50)).toEqual([row]);
    expect(tracker.observe([row], 100)).toEqual([]);
    expect(tracker.observe([row], 200)).toEqual([row]);
  });

  it('tracks simultaneous rows from one speaker independently when the earlier disappears', () => {
    const tracker = new CaptionRowTracker(100);
    const earlier = { speaker: 'Alice', text: 'earlier line' };
    const later = { speaker: 'Alice', text: 'later line' };

    expect(tracker.observe([earlier, later], 0)).toEqual([]);
    expect(tracker.observe([later], 50)).toEqual([earlier]);
    expect(tracker.observe([later], 99)).toEqual([]);
    expect(tracker.observe([later], 100)).toEqual([later]);
    expect(tracker.observe([later], 200)).toEqual([]);
  });

  it('tracks simultaneous rows without speakers as distinct rows', () => {
    const tracker = new CaptionRowTracker(100);
    const first = { speaker: null, text: 'first' };
    const second = { speaker: null, text: 'second' };

    expect(tracker.observe([first, second], 0)).toEqual([]);
    expect(tracker.observe([first, second], 100)).toEqual([first, second]);
  });

  it('restarts stability when a row grows or is re-flowed', () => {
    const tracker = new CaptionRowTracker(100);

    expect(tracker.observe([{ speaker: 'Alice', text: 'hello' }], 0)).toEqual(
      [],
    );
    expect(
      tracker.observe([{ speaker: 'Alice', text: 'hello world' }], 50),
    ).toEqual([]);
    expect(
      tracker.observe([{ speaker: 'Alice', text: 'hello  world' }], 100),
    ).toEqual([]);
    expect(
      tracker.observe([{ speaker: 'Alice', text: 'hello  world' }], 199),
    ).toEqual([]);
    expect(
      tracker.observe([{ speaker: 'Alice', text: 'hello  world' }], 200),
    ).toEqual([{ speaker: 'Alice', text: 'hello  world' }]);
  });

  it('finalizes an unreturned row when an unrelated row from the same speaker replaces it', () => {
    const tracker = new CaptionRowTracker(100);
    const first = { speaker: 'Alice', text: 'first thought' };
    const second = { speaker: 'Alice', text: 'unrelated thought' };

    expect(tracker.observe([first], 0)).toEqual([]);
    expect(tracker.observe([second], 50)).toEqual([first]);
    expect(tracker.observe([second], 150)).toEqual([second]);
  });

  it('does not merge a disappearing row with an unrelated same-speaker row', () => {
    const tracker = new CaptionRowTracker(100);
    const first = { speaker: 'Alice', text: 'はい、そうです' };
    const second = { speaker: 'Alice', text: 'はい、いいえ' };

    expect(tracker.observe([first], 0)).toEqual([]);
    expect(tracker.observe([second], 50)).toEqual([first]);
    expect(tracker.observe([second], 100)).toEqual([]);
    expect(tracker.observe([second], 150)).toEqual([second]);
    expect(tracker.observe([second], 200)).toEqual([]);
  });

  it('continues a same-speaker row when its text grows', () => {
    const tracker = new CaptionRowTracker(100);

    expect(
      tracker.observe([{ speaker: 'Alice', text: 'こんにちは' }], 0),
    ).toEqual([]);
    expect(
      tracker.observe([{ speaker: 'Alice', text: 'こんにちは、皆さん' }], 50),
    ).toEqual([]);
    expect(
      tracker.observe([{ speaker: 'Alice', text: 'こんにちは、皆さん' }], 150),
    ).toEqual([{ speaker: 'Alice', text: 'こんにちは、皆さん' }]);
    expect(
      tracker.observe([{ speaker: 'Alice', text: 'こんにちは、皆さん' }], 250),
    ).toEqual([]);
  });

  it('returns the old text when a same-speaker row shrinks and tracks the shorter row separately', () => {
    const tracker = new CaptionRowTracker(100);
    const oldRow = { speaker: 'Alice', text: 'こんにちは、皆さん' };
    const shorterRow = { speaker: 'Alice', text: 'こんにちは' };

    expect(tracker.observe([oldRow], 0)).toEqual([]);
    const returnedRows = [
      tracker.observe([shorterRow], 50),
      tracker.observe([shorterRow], 150),
      tracker.observe([shorterRow], 250),
    ].flat();

    expect(returnedRows).toEqual(expect.arrayContaining([oldRow, shorterRow]));
    expect(returnedRows.filter((row) => row.text === oldRow.text)).toHaveLength(
      1,
    );
    expect(
      returnedRows.filter((row) => row.text === shorterRow.text),
    ).toHaveLength(1);
  });

  it('prefers the longest matching tracked row when a shorter row disappears', () => {
    const tracker = new CaptionRowTracker(100);
    const shorterRow = { speaker: 'Alice', text: 'はい' };
    const earlierRow = { speaker: 'Alice', text: 'はい、そうです' };
    const finalRow = { speaker: 'Alice', text: 'はい、そうです。もう一度' };

    expect(tracker.observe([shorterRow, earlierRow], 0)).toEqual([]);
    expect(tracker.observe([finalRow], 50)).toEqual([shorterRow]);
    expect(tracker.observe([finalRow], 150)).toEqual([finalRow]);
    expect(tracker.observe([finalRow], 250)).toEqual([]);
  });

  it('does not continue an unreturned row when a same-speaker row shrinks in the next poll', () => {
    const tracker = new CaptionRowTracker(100);
    const oldRow = { speaker: 'Alice', text: 'はい、そうです' };
    const shorterRow = { speaker: 'Alice', text: 'はい' };

    expect(tracker.observe([oldRow], 0)).toEqual([]);
    const returnedRows = [
      tracker.observe([shorterRow], 50),
      tracker.observe([shorterRow], 150),
      tracker.observe([shorterRow], 250),
    ].flat();

    expect(returnedRows).toEqual(expect.arrayContaining([oldRow, shorterRow]));
    expect(returnedRows.filter((row) => row.text === oldRow.text)).toHaveLength(
      1,
    );
    expect(
      returnedRows.filter((row) => row.text === shorterRow.text),
    ).toHaveLength(1);
  });

  it('keeps a shortened correction in the same utterance without finalizing the old text', () => {
    const tracker = new CaptionRowTracker(100);
    const original = { speaker: 'Alice', text: 'はい、そうです' };
    const correction = { speaker: 'Alice', text: 'はい' };

    expect(tracker.observe([original], 0)).toEqual([]);
    expect(tracker.observe([correction], 50)).toEqual([]);
    expect(tracker.observe([correction], 150)).toEqual([correction]);
  });

  it.each([
    {
      initialText: 'hello',
      extendedText: 'hello world',
      expectedExtension: ' world',
    },
    {
      initialText: 'こんにちは',
      extendedText: 'こんにちは、皆さん',
      expectedExtension: '、皆さん',
    },
  ])(
    'returns only the newly added text when a finalized utterance grows',
    ({ initialText, extendedText, expectedExtension }) => {
      const tracker = new CaptionRowTracker(100);
      const initial = { speaker: 'Alice', text: initialText };
      const extended = { speaker: 'Alice', text: extendedText };

      expect(tracker.observe([initial], 0)).toEqual([]);
      expect(tracker.observe([initial], 100)).toEqual([initial]);
      expect(tracker.observe([extended], 150)).toEqual([]);
      expect(tracker.observe([extended], 250)).toEqual([
        { speaker: 'Alice', text: expectedExtension },
      ]);
    },
  );

  it('emits only the newly added text when the finalized prefix differs only in whitespace', () => {
    const tracker = new CaptionRowTracker(100);
    const initial = { speaker: null, text: 'a   b' };
    const extended = { speaker: null, text: 'a b cdef' };

    expect(tracker.observe([initial], 0)).toEqual([]);
    expect(tracker.observe([initial], 100)).toEqual([initial]);
    expect(tracker.observe([extended], 150)).toEqual([]);
    expect(tracker.observe([extended], 250)).toEqual([
      { speaker: null, text: 'cdef' },
    ]);
  });

  it.each([
    { finalized: 'go😀', grown: 'go😀 next', expected: 'next' },
    { finalized: 'go😀', grown: 'go😀next', expected: 'next' },
    { finalized: '😀', grown: '😀 😁', expected: '😁' },
  ])(
    'emits only the newly added text after a finalized prefix containing an emoji',
    ({ finalized, grown, expected }) => {
      const tracker = new CaptionRowTracker(100);
      const finalizedRow = { speaker: null, text: finalized };
      const grownRow = { speaker: null, text: grown };

      expect(tracker.observe([finalizedRow], 0)).toEqual([]);
      expect(tracker.observe([finalizedRow], 100)).toEqual([finalizedRow]);
      expect(tracker.observe([grownRow], 150)).toEqual([]);
      expect(tracker.observe([grownRow], 250)).toEqual([
        { speaker: null, text: expected },
      ]);
    },
  );
});

describe('CaptionRowTracker unfinalized rows', () => {
  it('returns only the growing suffix and filters by its change time', () => {
    const tracker = new CaptionRowTracker(100);
    const reader = tracker as unknown as {
      unfinalizedRows: (changedSinceMs: number) => CaptionRow[];
    };
    expect(typeof reader.unfinalizedRows).toBe('function');

    tracker.observe([{ speaker: 'Guest', text: 'はい' }], 1000);
    expect(reader.unfinalizedRows(1000)).toEqual([
      { speaker: 'Guest', text: 'はい' },
    ]);
    expect(tracker.observe([{ speaker: 'Guest', text: 'はい' }], 1100)).toEqual(
      [{ speaker: 'Guest', text: 'はい' }],
    );
    expect(reader.unfinalizedRows(1000)).toEqual([]);
    tracker.observe([{ speaker: 'Guest', text: 'はい、録画は結構です' }], 1200);
    expect(reader.unfinalizedRows(1150)).toEqual([
      { speaker: 'Guest', text: '、録画は結構です' },
    ]);
    expect(reader.unfinalizedRows(1201)).toEqual([]);
  });

  it('returns the whole text of a row that is not finalized yet', () => {
    const tracker = new CaptionRowTracker(100);
    const reader = tracker as unknown as {
      unfinalizedRows: (changedSinceMs: number) => CaptionRow[];
    };
    expect(typeof reader.unfinalizedRows).toBe('function');

    tracker.observe([{ speaker: 'Guest', text: 'はい' }], 1000);

    expect(reader.unfinalizedRows(1000)).toEqual([
      { speaker: 'Guest', text: 'はい' },
    ]);
  });
});
