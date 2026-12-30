import {
  ConversationLogEntry,
  ConversationLogRepository,
} from './ConversationLogRepository';
import * as conversationLogAppendUseCase from './ConversationLogAppendUseCase';

class FakeConversationLogRepository implements ConversationLogRepository {
  entries: ConversationLogEntry[] = [];
  append = async (entry: ConversationLogEntry): Promise<void> => {
    this.entries.push(entry);
  };
  discard = async (): Promise<void> => {};
}

type ConversationLogEntryInput = Omit<
  ConversationLogEntry,
  'recordingOffsetMs'
> & { startedAtMs: number; recorderStartedAtMs: number | null };

const utterance = (
  overrides: Partial<ConversationLogEntryInput> = {},
): ConversationLogEntryInput => ({
  speakerName: 'Guest Taro',
  speakerRole: 'participant',
  atMs: 1200,
  startedAtMs: 1000,
  recorderStartedAtMs: 500,
  text: 'はい',
  ...overrides,
});

const appendConversationLogEntry = (
  repository: ConversationLogRepository,
  entry: ConversationLogEntryInput,
  previous: ConversationLogEntry | null,
) =>
  conversationLogAppendUseCase.appendConversationLogEntry(
    repository,
    entry as unknown as ConversationLogEntry,
    previous,
  );

const resolveConversationLogSpeaker = (
  speakerName: string | null,
  entry: ConversationLogEntryInput,
): ConversationLogEntryInput | 'pending' =>
  (
    conversationLogAppendUseCase as typeof conversationLogAppendUseCase & {
      resolveConversationLogSpeaker: (
        speakerName: string | null,
        entry: ConversationLogEntryInput,
      ) => ConversationLogEntryInput | 'pending';
    }
  ).resolveConversationLogSpeaker(speakerName, entry);

describe('appendConversationLogEntry', () => {
  it.each([
    {
      name: 'duplicates a transcript sentence reported after the spoken sentence',
      entries: [utterance(), utterance({ atMs: 1250 })],
      expectedTexts: ['はい'],
    },
    {
      name: 'keeps two different sentences',
      entries: [
        utterance(),
        utterance({ atMs: 1250, startedAtMs: 1200, text: 'いいえ' }),
      ],
      expectedTexts: ['はい', 'いいえ'],
    },
    {
      name: 'keeps a repeated sentence after a different utterance',
      entries: [
        utterance(),
        utterance({ atMs: 1250, startedAtMs: 1200, text: 'いいえ' }),
        utterance({ atMs: 1500, startedAtMs: 1450 }),
      ],
      expectedTexts: ['はい', 'いいえ', 'はい'],
    },
  ])(
    'B1 writes one line per utterance when it $name',
    async ({ entries, expectedTexts }) => {
      const repository = new FakeConversationLogRepository();
      let previous: ConversationLogEntry | null = null;
      for (const entry of entries) {
        await appendConversationLogEntry(repository, entry, previous);
        previous = repository.entries.at(-1) ?? null;
      }
      expect(repository.entries.map(({ text }) => text)).toEqual(expectedTexts);
    },
  );

  it.each(['？', ''])(
    'B2 never writes a punctuation-only or empty text: %p',
    async (text) => {
      const repository = new FakeConversationLogRepository();
      await appendConversationLogEntry(repository, utterance({ text }), null);
      expect(repository.entries).toEqual([]);
    },
  );

  it('B3 holds an utterance until its speaker name is known, then writes it once', async () => {
    const repository = new FakeConversationLogRepository();
    const pendingUtterance = utterance({ speakerName: '' });
    expect(resolveConversationLogSpeaker(null, pendingUtterance)).toBe(
      'pending',
    );
    expect(repository.entries).toEqual([]);
    const resolved = resolveConversationLogSpeaker(
      'Guest Taro',
      pendingUtterance,
    );
    expect(resolved).not.toBe('pending');
    if (resolved === 'pending')
      throw new Error('speaker name should be resolved');
    await appendConversationLogEntry(repository, resolved, null);
    await appendConversationLogEntry(
      repository,
      resolved,
      repository.entries[0],
    );
    expect(repository.entries).toEqual([
      expect.objectContaining({ speakerName: 'Guest Taro', text: 'はい' }),
    ]);
  });

  it.each([
    { startedAtMs: 1000, recorderStartedAtMs: 500, expectedOffset: 500 },
    { startedAtMs: 499, recorderStartedAtMs: 500, expectedOffset: null },
    { startedAtMs: 1000, recorderStartedAtMs: null, expectedOffset: null },
  ])(
    'B4 computes recordingOffsetMs from the utterance start',
    async ({ startedAtMs, recorderStartedAtMs, expectedOffset }) => {
      const repository = new FakeConversationLogRepository();
      await appendConversationLogEntry(
        repository,
        utterance({ atMs: 1500, startedAtMs, recorderStartedAtMs }),
        null,
      );
      expect(repository.entries).toEqual([
        expect.objectContaining({ recordingOffsetMs: expectedOffset }),
      ]);
    },
  );

  it('uses the speech start for the log timestamp while retaining the recording offset', async () => {
    const repository = new FakeConversationLogRepository();
    await appendConversationLogEntry(
      repository,
      utterance({ atMs: 1800, startedAtMs: 1300, recorderStartedAtMs: 1000 }),
      null,
    );

    expect(repository.entries).toEqual([
      expect.objectContaining({ atMs: 1300, recordingOffsetMs: 300 }),
    ]);
  });
});
