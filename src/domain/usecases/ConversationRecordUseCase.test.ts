import { VoiceSpeech } from '../entities/VoiceSpeech';
import {
  ConversationLogEntry,
  ConversationLogRepository,
} from './ConversationLogRepository';
import { ConversationRecordUseCase } from './ConversationRecordUseCase';
import { RecordingScreenPresenter } from './adapter-interfaces/RecordingScreenPresenter';
import { VoiceSessionEventLog } from './adapter-interfaces/VoiceSessionEventLog';

class FakeConversationLogRepository implements ConversationLogRepository {
  entries: ConversationLogEntry[] = [];
  pendingAppend: Promise<void> | null = null;
  discarded = false;
  append = async (entry: ConversationLogEntry): Promise<void> => {
    if (this.pendingAppend !== null) await this.pendingAppend;
    this.entries.push(entry);
  };
  discard = async (): Promise<void> => {
    this.discarded = true;
    this.entries = [];
  };
}

class FakeScreen implements RecordingScreenPresenter {
  captions: { speakerName: string; text: string }[] = [];
  activeSpeakers: (string | null)[] = [];
  showCaption = async (caption: { speakerName: string; text: string }) => {
    this.captions.push(caption);
  };
  showActiveSpeaker = async (speakerName: string | null) => {
    this.activeSpeakers.push(speakerName);
  };
}

type ParticipantDirectoryFake = {
  listOtherParticipantNames: () => Promise<string[]>;
  listActiveSpeakerNames: () => Promise<string[]>;
};

class FakeSessionEventLog implements VoiceSessionEventLog {
  allowCount = 0;
  discardCount = 0;
  append = jest.fn();
  allowTranscripts = () => {
    this.allowCount += 1;
  };
  discardTranscripts = async () => {
    this.discardCount += 1;
  };
}

const participantSpeech = (
  overrides: Partial<VoiceSpeech> = {},
): VoiceSpeech => ({
  speechId: 'speech-participant-1',
  speakerRole: 'participant',
  text: 'はい、録画して大丈夫です。お願いします',
  startedAtMs: 1200,
  completed: true,
  ...overrides,
});

describe('ConversationRecordUseCase', () => {
  it('merges same-speaker continuation captions within three seconds and removes Japanese punctuation spacing', async () => {
    const repository = new FakeConversationLogRepository();
    const recorder = new ConversationRecordUseCase({
      repository,
      screen: null,
      sessionEventLog: null,
      botSpeakerName: 'Internal Hanako',
      now: () => 4000,
      log: jest.fn(),
      participantDirectory: {
        listOtherParticipantNames: async () => ['Guest Taro'],
        listActiveSpeakerNames: async () => [],
      },
    });
    await recorder.grantConsent();
    recorder.noteSpeech(
      participantSpeech({
        speechId: 'speech-continuation-first',
        text: 'ファシリ',
        startedAtMs: 1000,
      }),
    );
    recorder.noteSpeech(
      participantSpeech({
        speechId: 'speech-continuation-second',
        text: 'テーションボットさん、担当者の連絡先も教えてください 。',
        startedAtMs: 2500,
      }),
    );

    await recorder.flush();

    expect(repository.entries).toEqual([
      expect.objectContaining({
        speakerName: 'Guest Taro',
        text: 'ファシリテーションボットさん、担当者の連絡先も教えてください。',
      }),
    ]);
  });

  it('uses the only Meet participant name for participant records and screen captions without a caption row', async () => {
    const repository = new FakeConversationLogRepository();
    const screen = new FakeScreen();
    const recorder = new ConversationRecordUseCase({
      repository,
      screen,
      sessionEventLog: null,
      botSpeakerName: 'Facilitator Bot',
      now: () => 2000,
      log: jest.fn(),
      participantDirectory: {
        listOtherParticipantNames: async () => ['Guest Taro'],
        listActiveSpeakerNames: async () => [],
      } satisfies ParticipantDirectoryFake,
    });
    await recorder.grantConsent();
    recorder.noteSpeech(participantSpeech());
    await recorder.flush();

    expect(repository.entries[0]).toEqual(
      expect.objectContaining({ speakerName: 'Guest Taro' }),
    );
    expect(screen.captions[0]).toEqual({
      speakerName: 'Guest Taro',
      text: participantSpeech().text,
    });
  });
  it('holds utterances until consent, then writes the completed full utterance once with its start time and recording offset', async () => {
    const repository = new FakeConversationLogRepository();
    const sessionEventLog = new FakeSessionEventLog();
    const recorder = new ConversationRecordUseCase({
      repository,
      screen: null,
      sessionEventLog,
      botSpeakerName: 'Facilitator Bot',
      now: () => 2000,
      log: jest.fn(),
    });
    recorder.noteRecordingStarted(1000);
    recorder.noteCaption({
      timestamp: '1970-01-01T00:00:01.200Z',
      speaker: 'Guest Taro',
      text: participantSpeech().text,
    });
    recorder.noteSpeech(participantSpeech({ completed: false, text: 'はい' }));
    recorder.noteSpeech(participantSpeech());

    await recorder.flush();
    expect(repository.entries).toEqual([]);
    await recorder.grantConsent();
    await recorder.flush();

    expect(repository.entries).toEqual([
      {
        speakerName: 'Guest Taro',
        speakerRole: 'participant',
        atMs: 1200,
        recordingOffsetMs: 200,
        text: 'はい、録画して大丈夫です。お願いします',
      },
    ]);
    expect(sessionEventLog.allowCount).toBe(1);
  });

  it('uses the configured bot name and spoken completed text, never the Meet self-name', async () => {
    const repository = new FakeConversationLogRepository();
    const recorder = new ConversationRecordUseCase({
      repository,
      screen: null,
      sessionEventLog: null,
      botSpeakerName: 'Facilitator Bot',
      now: () => 2000,
      log: jest.fn(),
    });
    recorder.noteRecordingStarted(1000);
    await recorder.grantConsent();
    recorder.noteCaption({
      timestamp: '1970-01-01T00:00:01.500Z',
      speaker: 'あなた',
      text: '送信した指示',
    });
    recorder.noteSpeech({
      speechId: 'speech-bot-1',
      speakerRole: 'bot',
      text: '実際に話した文',
      startedAtMs: 1500,
      completed: true,
    });
    await recorder.flush();

    expect(repository.entries).toEqual([
      {
        speakerName: 'Facilitator Bot',
        speakerRole: 'bot',
        atMs: 1500,
        recordingOffsetMs: 500,
        text: '実際に話した文',
      },
    ]);
    expect(JSON.stringify(repository.entries)).not.toContain('あなた');
    expect(JSON.stringify(repository.entries)).not.toContain('送信した指示');
  });

  it('shows in-progress text with the resolved speaker and clears the active speaker on completion', async () => {
    const screen = new FakeScreen();
    const recorder = new ConversationRecordUseCase({
      repository: new FakeConversationLogRepository(),
      screen,
      sessionEventLog: null,
      botSpeakerName: 'Facilitator Bot',
      now: () => 2000,
      log: jest.fn(),
      participantDirectory: {
        listOtherParticipantNames: async () => ['Guest Taro'],
        listActiveSpeakerNames: async () => [],
      },
    });
    recorder.noteSpeech(
      participantSpeech({ speechId: 'voice', completed: false, text: '' }),
    );
    recorder.noteSpeech(
      participantSpeech({ completed: false, text: '全文の途中' }),
    );
    recorder.noteSpeech(
      participantSpeech({ completed: true, text: '全文の完成' }),
    );
    recorder.noteSpeech(participantSpeech({ speechId: 'voice', text: '' }));
    await recorder.flush();

    expect(screen.captions).toEqual([
      { speakerName: 'Guest Taro', text: '全文の途中' },
      { speakerName: 'Guest Taro', text: '全文の完成' },
    ]);
    expect(screen.activeSpeakers).toEqual(['Guest Taro', null]);
  });

  it('waits for pending appends before discarding the log and transcript text', async () => {
    const repository = new FakeConversationLogRepository();
    let releaseAppend!: () => void;
    repository.pendingAppend = new Promise<void>((resolve) => {
      releaseAppend = resolve;
    });
    const sessionEventLog = new FakeSessionEventLog();
    const recorder = new ConversationRecordUseCase({
      repository,
      screen: null,
      sessionEventLog,
      botSpeakerName: 'Facilitator Bot',
      now: () => 2000,
      log: jest.fn(),
    });
    await recorder.grantConsent();
    recorder.noteSpeech(participantSpeech());
    const discard = recorder.discard();
    await Promise.resolve();
    expect(repository.discarded).toBe(false);
    releaseAppend();
    await discard;

    expect(repository.discarded).toBe(true);
    expect(sessionEventLog.discardCount).toBe(1);
  });

  it('does not write punctuation-only speech', async () => {
    const repository = new FakeConversationLogRepository();
    const recorder = new ConversationRecordUseCase({
      repository,
      screen: null,
      sessionEventLog: null,
      botSpeakerName: 'Facilitator Bot',
      now: () => 2000,
      log: jest.fn(),
    });
    await recorder.grantConsent();
    recorder.noteSpeech(participantSpeech({ text: '？！？' }));
    await recorder.flush();
    expect(repository.entries).toEqual([]);
  });

  it('removes leading punctuation and whitespace from captions and omits punctuation-only captions', async () => {
    const screen = new FakeScreen();
    const recorder = new ConversationRecordUseCase({
      repository: new FakeConversationLogRepository(),
      screen,
      sessionEventLog: null,
      botSpeakerName: 'Facilitator Bot',
      now: () => 2000,
      log: jest.fn(),
      participantDirectory: {
        listOtherParticipantNames: async () => ['Guest Taro'],
        listActiveSpeakerNames: async () => [],
      },
    });

    recorder.noteSpeech(
      participantSpeech({ completed: false, text: ' 。次の' }),
    );
    recorder.noteSpeech(participantSpeech({ completed: false, text: '！？' }));
    await recorder.flush();

    expect(screen.captions).toEqual([
      { speakerName: 'Guest Taro', text: '次の' },
    ]);
  });

  it('trims whitespace exposed after removing leading punctuation from a transcript line', async () => {
    const repository = new FakeConversationLogRepository();
    const recorder = new ConversationRecordUseCase({
      repository,
      screen: null,
      sessionEventLog: null,
      botSpeakerName: 'Facilitator Bot',
      now: () => 2000,
      log: jest.fn(),
      participantDirectory: {
        listOtherParticipantNames: async () => ['Guest Taro'],
        listActiveSpeakerNames: async () => [],
      },
    });
    await recorder.grantConsent();
    recorder.noteSpeech(
      participantSpeech({ text: '。 次の議題に進みましょう' }),
    );

    await recorder.flush();

    expect(repository.entries).toEqual([
      expect.objectContaining({ text: '次の議題に進みましょう' }),
    ]);
  });

  it('clears the caption on request after the earlier captions', async () => {
    const screen = new FakeScreen();
    const recorder = new ConversationRecordUseCase({
      repository: new FakeConversationLogRepository(),
      screen,
      sessionEventLog: null,
      botSpeakerName: 'Facilitator Bot',
      now: () => 2000,
      log: jest.fn(),
    });
    recorder.noteSpeech(participantSpeech({ text: 'はい' }));
    await recorder.clearCaption();

    expect(screen.captions.at(-1)).toEqual({ speakerName: '', text: '' });
  });

  it('keeps the last participant name after the participant has left', async () => {
    const repository = new FakeConversationLogRepository();
    let names = ['Guest Taro'];
    const recorder = new ConversationRecordUseCase({
      repository,
      screen: null,
      sessionEventLog: null,
      botSpeakerName: 'Facilitator Bot',
      now: () => 2000,
      log: jest.fn(),
      participantDirectory: {
        listOtherParticipantNames: async () => names,
        listActiveSpeakerNames: async () => [],
      },
    });
    await recorder.grantConsent();
    recorder.noteSpeech(participantSpeech({ speechId: 'first' }));
    names = [];
    recorder.noteSpeech(participantSpeech({ speechId: 'second' }));
    await recorder.flush();

    expect(repository.entries[1]).toEqual(
      expect.objectContaining({ speakerName: 'Guest Taro' }),
    );
  });

  it('logs a closed participant directory and still flushes using the last name', async () => {
    const repository = new FakeConversationLogRepository();
    const log = jest.fn();
    let directoryClosed = false;
    const recorder = new ConversationRecordUseCase({
      repository,
      screen: null,
      sessionEventLog: null,
      botSpeakerName: 'Facilitator Bot',
      now: () => 2000,
      log,
      participantDirectory: {
        listOtherParticipantNames: async () => {
          if (directoryClosed) throw new Error('page closed');
          return ['Guest Taro'];
        },
        listActiveSpeakerNames: async () => [],
      },
    });
    await recorder.grantConsent();
    recorder.noteSpeech(participantSpeech({ speechId: 'first' }));
    directoryClosed = true;
    recorder.noteSpeech(participantSpeech({ speechId: 'second' }));

    await expect(recorder.flush()).resolves.toBeUndefined();
    expect(repository.entries[1]).toEqual(
      expect.objectContaining({ speakerName: 'Guest Taro' }),
    );
    expect(log).toHaveBeenCalledWith(expect.stringContaining('page closed'));
  });

  it('trims and combines continuation speeches from the same participant into one log line', async () => {
    const repository = new FakeConversationLogRepository();
    const recorder = new ConversationRecordUseCase({
      repository,
      screen: null,
      sessionEventLog: null,
      botSpeakerName: 'Facilitator Bot',
      now: () => 2000,
      log: jest.fn(),
      participantDirectory: {
        listOtherParticipantNames: async () => ['Guest Taro'],
        listActiveSpeakerNames: async () => [],
      },
    });
    await recorder.grantConsent();
    recorder.noteSpeech(
      participantSpeech({
        speechId: 'speech-participant-1',
        text: ' ファシリテーションボットさん',
      }),
    );
    recorder.noteSpeech(
      participantSpeech({
        speechId: 'speech-participant-2',
        text: '、今日の議題を教えてください',
        startedAtMs: 1300,
      }),
    );
    await recorder.flush();

    expect(repository.entries).toEqual([
      expect.objectContaining({
        speakerName: 'Guest Taro',
        text: 'ファシリテーションボットさん、今日の議題を教えてください',
      }),
    ]);
  });
});

describe('ConversationRecordUseCase voice-level utterances', () => {
  const voice = (
    speakerRole: VoiceSpeech['speakerRole'],
    edge: 'start' | 'stop',
    id: string,
  ): VoiceSpeech => ({
    speechId: id,
    speakerRole,
    text: '',
    startedAtMs: Date.now(),
    completed: edge === 'stop',
  });
  const words = (
    speakerRole: VoiceSpeech['speakerRole'],
    id: string,
    text: string,
  ): VoiceSpeech => ({
    speechId: id,
    speakerRole,
    text,
    startedAtMs: Date.now(),
    completed: false,
  });
  const setUp = async () => {
    jest.setSystemTime(0);
    const repository = new FakeConversationLogRepository();
    const screen = new FakeScreen();
    const recorder = new ConversationRecordUseCase({
      repository,
      screen,
      sessionEventLog: null,
      botSpeakerName: 'Bot',
      now: () => Date.now(),
      log: jest.fn(),
      participantDirectory: {
        listOtherParticipantNames: async () => ['Guest'],
        listActiveSpeakerNames: async () => [],
      },
    });
    await recorder.grantConsent();
    const at = async (ms: number, speech?: () => VoiceSpeech) => {
      await jest.advanceTimersByTimeAsync(ms - Date.now());
      if (speech !== undefined) recorder.noteSpeech(speech());
      await jest.advanceTimersByTimeAsync(0);
    };
    return { repository, screen, recorder, at };
  };
  const lines = (repository: FakeConversationLogRepository) =>
    repository.entries.map((e) => [e.speakerName, e.atMs, e.text]);

  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('makes the bot text wait for the voice before lighting the frame or showing a caption', async () => {
    const { repository, screen, recorder, at } = await setUp();
    await at(1000, () => words('bot', 't1', 'こんにちは。'));
    expect(screen.captions).toEqual([]);
    expect(screen.activeSpeakers).toEqual([]);
    await at(3500, () => voice('bot', 'start', 'v1'));
    expect(screen.captions).toEqual([
      { speakerName: 'Bot', text: 'こんにちは。' },
    ]);
    expect(screen.activeSpeakers).toEqual(['Bot']);
    await at(5000, () => voice('bot', 'stop', 'v1'));
    await at(10000);
    expect(lines(repository)).toEqual([['Bot', 3500, 'こんにちは。']]);
    await recorder.flush();
  });

  it('completes the record with late participant text without lighting the frame again', async () => {
    const { repository, screen, at } = await setUp();
    await at(1000, () => voice('participant', 'start', 'v1'));
    await at(1500, () => voice('participant', 'stop', 'v1'));
    await at(2500);
    await at(2900, () => words('participant', 't1', 'はい。'));
    await at(9000);
    expect(screen.activeSpeakers).toEqual(['Guest', null]);
    expect(lines(repository)).toEqual([['Guest', 1000, 'はい。']]);
  });

  it('keeps the frame through a short pause and one line across the pieces', async () => {
    const { repository, screen, at } = await setUp();
    await at(1000, () => voice('participant', 'start', 'v1'));
    await at(2000, () => words('participant', 't1', '前半と'));
    await at(3000, () => voice('participant', 'stop', 'v1'));
    await at(3500, () => voice('participant', 'start', 'v2'));
    await at(4500, () => words('participant', 't2', '前半と後半。'));
    await at(5000, () => voice('participant', 'stop', 'v2'));
    await at(9000);
    expect(screen.activeSpeakers).toEqual(['Guest', null]);
    expect(lines(repository)).toEqual([['Guest', 1000, '前半と後半。']]);
  });

  it('starts a new line after the other side spoke, gives the bot frame priority and keeps start order', async () => {
    const { repository, screen, at } = await setUp();
    await at(1000, () => voice('participant', 'start', 'p1'));
    await at(2000, () => words('participant', 't1', '質問です。'));
    await at(2500, () => voice('bot', 'start', 'b1'));
    await at(2600, () => words('bot', 't2', '回答です。'));
    await at(3000, () => voice('bot', 'stop', 'b1'));
    await at(4000);
    expect(screen.activeSpeakers).toEqual(['Guest', 'Bot', 'Guest']);
    await at(8000);
    expect(lines(repository)).toEqual([]);
    await at(9000, () => voice('participant', 'stop', 'p1'));
    await at(15000);
    expect(lines(repository)).toEqual([
      ['Guest', 1000, '質問です。'],
      ['Bot', 2500, '回答です。'],
    ]);
  });

  it('keeps a reply on one line when the earlier participant words complete during the reply', async () => {
    const { repository, at } = await setUp();
    await at(61000, () => voice('participant', 'start', 'p1'));
    await at(63800, () => words('participant', 't1', '教えて'));
    await at(63820, () => voice('participant', 'stop', 'p1'));
    await at(64460, () => words('participant', 't1', '教えてください'));
    await at(64470, () => words('bot', 't2', '申し訳'));
    await at(64610, () => words('bot', 't2', '申し訳ありません'));
    await at(64990, () => voice('bot', 'start', 'b1'));
    await at(65000, () => ({
      ...words('participant', 't1', '教えてください'),
      completed: true,
    }));
    await at(65100, () => words('bot', 't2', '申し訳ありません。その'));
    await at(66000, () =>
      words(
        'bot',
        't2',
        '申し訳ありません。その情報は私の手元にありません。担当の者にご確認ください。',
      ),
    );
    await at(70000, () => voice('bot', 'stop', 'b1'));
    await at(90000);
    expect(lines(repository).map(([name, , text]) => [name, text])).toEqual([
      ['Guest', '教えてください'],
      [
        'Bot',
        '申し訳ありません。その情報は私の手元にありません。担当の者にご確認ください。',
      ],
    ]);
  });

  it('writes no line for noise without text', async () => {
    const { repository, recorder, at } = await setUp();
    await at(1000, () => voice('participant', 'start', 'v1'));
    await at(1300, () => voice('participant', 'stop', 'v1'));
    await at(9000);
    await recorder.flush();
    expect(repository.entries).toEqual([]);
  });

  it('records text without a voice event at the text time after a bounded wait', async () => {
    const { repository, at } = await setUp();
    await at(1000, () => words('bot', 't1', '声のない文。'));
    await at(10000);
    expect(lines(repository)).toEqual([['Bot', 1000, '声のない文。']]);
  });
});

describe('late transcript and caption boundary contract', () => {
  const speech = (
    id: string,
    role: VoiceSpeech['speakerRole'],
    text: string,
    completed: boolean,
  ): VoiceSpeech => ({
    speechId: id,
    speakerRole: role,
    text,
    startedAtMs: Date.now(),
    completed,
  });

  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('keeps a late unfinished continuation in the voiced line after a bot overlap', async () => {
    jest.setSystemTime(0);
    const repository = new FakeConversationLogRepository();
    const recorder = new ConversationRecordUseCase({
      repository,
      screen: null,
      sessionEventLog: null,
      botSpeakerName: 'Bot',
      now: () => Date.now(),
      log: jest.fn(),
      participantDirectory: {
        listOtherParticipantNames: async () => ['Guest'],
        listActiveSpeakerNames: async () => [],
      },
    });
    await recorder.grantConsent();
    recorder.noteSpeech(speech('customer', 'participant', '録画を', false));
    jest.advanceTimersByTime(1000);
    recorder.noteSpeech(
      speech('customer', 'participant', '録画を開始して良いでしょうか？', true),
    );
    recorder.noteSpeech(
      speech(
        'bot',
        'bot',
        'ありがとうございます。では開始させていただきます。',
        true,
      ),
    );
    await recorder.flush();
    expect(repository.entries.map((entry) => entry.text)).toEqual([
      '録画を開始して良いでしょうか？',
      'ありがとうございます。では開始させていただきます。',
    ]);
  });

  it('shows no caption from an utterance that predates clearCaption', async () => {
    jest.setSystemTime(0);
    const screen = new FakeScreen();
    const recorder = new ConversationRecordUseCase({
      repository: new FakeConversationLogRepository(),
      screen,
      sessionEventLog: null,
      botSpeakerName: 'Bot',
      now: () => Date.now(),
      log: jest.fn(),
      participantDirectory: {
        listOtherParticipantNames: async () => ['Guest'],
        listActiveSpeakerNames: async () => [],
      },
    });
    recorder.noteSpeech(speech('old', 'participant', '録画前の文', false));
    await recorder.clearCaption();
    recorder.noteSpeech(
      speech('old', 'participant', '録画前の文の続き。', true),
    );
    await jest.advanceTimersByTimeAsync(5000);
    expect(screen.captions).toEqual([
      { speakerName: 'Guest', text: '録画前の文' },
      { speakerName: '', text: '' },
    ]);
  });
});

describe('one line per spoken utterance under unreliable voice detection', () => {
  type Step =
    | { at: number; delta: string }
    | { at: number; instruction: string }
    | { at: number; participant: string }
    | { at: number; voice: 'start' | 'stop' };

  const replay = async (steps: Step[]) => {
    jest.setSystemTime(0);
    const repository = new FakeConversationLogRepository();
    const recorder = new ConversationRecordUseCase({
      repository,
      screen: new FakeScreen(),
      sessionEventLog: null,
      botSpeakerName: 'Bot',
      now: () => Date.now(),
      log: jest.fn(),
      participantDirectory: {
        listOtherParticipantNames: async () => ['Guest'],
        listActiveSpeakerNames: async () => [],
      },
    });
    await recorder.grantConsent();
    let buffer = '';
    let speechNumber = 0;
    let lastDeltaAt = 0;
    for (const step of [...steps].sort((a, b) => a.at - b.at)) {
      await jest.advanceTimersByTimeAsync(Math.max(0, step.at - Date.now()));
      const base = { startedAtMs: Date.now(), completed: false };
      if ('delta' in step) {
        if (Date.now() - lastDeltaAt > 800) {
          buffer = '';
          speechNumber += 1;
        }
        lastDeltaAt = Date.now();
        buffer += step.delta;
        recorder.noteSpeech({
          ...base,
          speechId: `bot-${speechNumber}`,
          speakerRole: 'bot',
          text: buffer,
        });
      } else if ('instruction' in step) {
        recorder.noteSpeech({
          ...base,
          speechId: `instruction-${step.at}`,
          speakerRole: 'bot',
          text: step.instruction,
          instructed: true,
        });
      } else if ('participant' in step) {
        recorder.noteSpeech({
          ...base,
          speechId: `participant-${step.at}`,
          speakerRole: 'participant',
          text: step.participant,
          completed: true,
        });
      } else {
        recorder.noteSpeech({
          ...base,
          speechId: `voice-${step.at}`,
          speakerRole: 'bot',
          text: '',
          completed: step.voice === 'stop',
        });
      }
    }
    await jest.advanceTimersByTimeAsync(20000);
    await recorder.flush();
    const atMs = repository.entries.map((entry) => entry.atMs);
    expect(atMs).toEqual([...atMs].sort((a, b) => a - b));
    return repository.entries.map((entry) => entry.text);
  };

  const deltas = (from: number, texts: string[]): Step[] =>
    texts.map((delta, index) => ({ at: from + index * 220, delta }));

  const greeting = 'こんにちは。本日の進行を担当します。';
  const question = '録画と文字起こしを行って良いでしょうか。';
  const thanks = 'ありがとうございます。では開始させていただきます。';
  const conversation: Step[] = [
    { at: 0, instruction: greeting },
    ...deltas(2000, ['こんにちは。', '本日の', '進行を', '担当']),
    { at: 2840, instruction: question },
    ...deltas(3000, ['します。', '録', '画と文字起こしを', '行って良い']),
    ...deltas(4300, ['でしょうか。']),
    { at: 11000, participant: 'はい、大丈夫です。' },
    { at: 15390, instruction: thanks },
    ...deltas(17050, ['ありがとうございます。', 'では開始', 'さ', 'せて']),
    ...deltas(17960, ['いただ', 'き', 'ます', '。']),
  ];
  const expected = [greeting, question, 'はい、大丈夫です。', thanks];

  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('keeps each instruction on its own line in the observed event order', async () => {
    const voices: Step[] = [
      [1670, 2220],
      [4220, 4960],
      [16500, 16910],
      [18710, 19130],
    ].flatMap(([from, to]): Step[] => [
      { at: from, voice: 'start' },
      { at: to, voice: 'stop' },
    ]);
    expect(await replay([...conversation, ...voices])).toEqual(expected);
  });

  it('separates two instructions whose texts arrive without a pause', async () => {
    const reAsk = 'では文字起こしはよろしいでしょうか?';
    const start =
      'ありがとうございます。では文字起こしだけ開始させていただきます。';
    expect(
      await replay([
        { at: 0, instruction: reAsk },
        ...deltas(1000, ['では文字起こしは', 'よろしいでしょうか?']),
        { at: 1300, instruction: start },
        ...deltas(1440, [
          'ありがとうございます。',
          'では文字起こしだけ',
          '開始させていただきます。',
        ]),
      ]),
    ).toEqual([reAsk, start]);
  });

  const agenda = '次の議題は、来月の定例日程です。';

  it.each([
    {
      name: 'a word added at the start',
      spoken: ['はい、', '次の議題は、', '来月の定例日程', 'です。'],
    },
    {
      name: 'a word added at the end',
      spoken: ['次の議題は、', '来月の定例日程です', 'よね。'],
    },
    {
      name: 'a slightly shorter reading',
      spoken: ['次の議題は、', '来月の定例', 'です。'],
    },
  ])('keeps one sentence on one line with $name', async ({ spoken }) => {
    expect(
      await replay([{ at: 0, instruction: agenda }, ...deltas(1000, spoken)]),
    ).toEqual([spoken.join('')]);
  });

  it.each([
    {
      name: 'a word added to the first',
      first: ['はい、', 'こんにちは。', '本日の進行を担当します', 'よ。'],
    },
    {
      name: 'the last period of the first left out',
      first: ['こんにちは。', '本日の進行を担当します'],
    },
    {
      name: 'the first read slightly shorter',
      first: ['こんにちは。', '本日の進行役です。'],
    },
  ])('gives two instructions two lines with $name', async ({ first }) => {
    expect(
      await replay([
        { at: 0, instruction: greeting },
        ...deltas(1000, first),
        { at: 1300, instruction: question },
        ...deltas(2000, [question]),
      ]),
    ).toEqual([first.join(''), question]);
  });

  it('writes the same lines wherever voice events are inserted, delayed or missing', async () => {
    let state = 1;
    const random = (limit: number): number => {
      state = (state * 48271) % 2147483647;
      return state % limit;
    };
    for (let seed = 0; seed < 200; seed += 1) {
      const voices: Step[] = [];
      for (let count = random(12); count > 0; count -= 1) {
        const at = random(20000);
        if (random(4) !== 0) voices.push({ at, voice: 'start' });
        if (random(4) !== 0)
          voices.push({ at: at + random(3000), voice: 'stop' });
      }
      expect({
        seed,
        lines: await replay([...conversation, ...voices]),
      }).toEqual({ seed, lines: expected });
    }
  });
});

describe('instructed bot speech timing', () => {
  it('keeps the bot line start when participant speech overlaps bot voice', async () => {
    const repository = new FakeConversationLogRepository();
    const recorder = new ConversationRecordUseCase({
      repository,
      screen: null,
      sessionEventLog: null,
      botSpeakerName: 'Bot',
      now: () => 1000,
      log: jest.fn(),
      participantDirectory: {
        listOtherParticipantNames: async () => ['Guest'],
        listActiveSpeakerNames: async () => [],
      },
    });
    await recorder.grantConsent();
    recorder.noteSpeech({
      speechId: 'instruction',
      speakerRole: 'bot',
      text: '次の案内です。',
      startedAtMs: 100,
      completed: false,
      instructed: true,
    });
    recorder.noteSpeech({
      speechId: 'bot-voice',
      speakerRole: 'bot',
      text: '',
      startedAtMs: 200,
      completed: false,
    });
    recorder.noteSpeech({
      speechId: 'participant',
      speakerRole: 'participant',
      text: 'はい。',
      startedAtMs: 300,
      completed: true,
    });
    recorder.noteSpeech({
      speechId: 'bot-voice',
      speakerRole: 'bot',
      text: '次の案内です。',
      startedAtMs: 400,
      completed: true,
    });

    await recorder.flush();

    expect(repository.entries).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ text: '次の案内です。', atMs: 200 }),
      ]),
    );
  });

  it('uses the later voice start after a paused earlier bot line', async () => {
    const repository = new FakeConversationLogRepository();
    const recorder = new ConversationRecordUseCase({
      repository,
      screen: null,
      sessionEventLog: null,
      botSpeakerName: 'Bot',
      now: () => 1000,
      log: jest.fn(),
      participantDirectory: {
        listOtherParticipantNames: async () => ['Guest'],
        listActiveSpeakerNames: async () => [],
      },
    });
    await recorder.grantConsent();
    recorder.noteSpeech({
      speechId: 'first-bot',
      speakerRole: 'bot',
      text: '最初の案内です。',
      startedAtMs: 100,
      completed: false,
    });
    recorder.noteSpeech({
      speechId: 'first-bot',
      speakerRole: 'bot',
      text: '最初の案内です。',
      startedAtMs: 200,
      completed: true,
    });
    recorder.noteSpeech({
      speechId: 'pause-start',
      speakerRole: 'bot',
      text: '',
      startedAtMs: 300,
      completed: false,
    });
    recorder.noteSpeech({
      speechId: 'participant',
      speakerRole: 'participant',
      text: 'はい。',
      startedAtMs: 400,
      completed: true,
    });
    recorder.noteSpeech({
      speechId: 'instruction',
      speakerRole: 'bot',
      text: '次の案内です。',
      startedAtMs: 500,
      completed: false,
      instructed: true,
    });
    recorder.noteSpeech({
      speechId: 'pause-start',
      speakerRole: 'bot',
      text: '次の案内です。',
      startedAtMs: 600,
      completed: false,
    });
    recorder.noteSpeech({
      speechId: 'real-start',
      speakerRole: 'bot',
      text: '',
      startedAtMs: 700,
      completed: false,
    });
    recorder.noteSpeech({
      speechId: 'real-start',
      speakerRole: 'bot',
      text: '次の案内です。',
      startedAtMs: 800,
      completed: true,
    });

    await recorder.flush();

    expect(repository.entries).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ text: '次の案内です。', atMs: 700 }),
      ]),
    );
  });

  it('keeps a voice start that arrives before its instructed transcript', async () => {
    const repository = new FakeConversationLogRepository();
    const recorder = new ConversationRecordUseCase({
      repository,
      screen: null,
      sessionEventLog: null,
      botSpeakerName: 'Bot',
      now: () => 1000,
      log: jest.fn(),
      participantDirectory: {
        listOtherParticipantNames: async () => ['Guest'],
        listActiveSpeakerNames: async () => [],
      },
    });
    await recorder.grantConsent();
    recorder.noteSpeech({
      speechId: 'voice-before-instruction',
      speakerRole: 'bot',
      text: '',
      startedAtMs: 200,
      completed: false,
    });
    recorder.noteSpeech({
      speechId: 'instruction-before-voice-text',
      speakerRole: 'bot',
      text: '次の案内です。',
      startedAtMs: 300,
      completed: false,
      instructed: true,
    });
    recorder.noteSpeech({
      speechId: 'voice-before-instruction',
      speakerRole: 'bot',
      text: '次の案内です。',
      startedAtMs: 400,
      completed: true,
    });

    await recorder.flush();

    expect(repository.entries).toEqual([
      expect.objectContaining({ text: '次の案内です。', atMs: 200 }),
    ]);
  });
});

describe('caption display failure', () => {
  it('keeps the spoken text in the log and logs the failure when showing the caption throws', async () => {
    const repository = new FakeConversationLogRepository();
    const screen = new FakeScreen();
    screen.showCaption = async () => {
      throw new Error('Target page, context or browser has been closed');
    };
    const log = jest.fn();
    const recorder = new ConversationRecordUseCase({
      repository,
      screen,
      sessionEventLog: null,
      botSpeakerName: 'Bot',
      now: () => 1000,
      log,
      participantDirectory: null,
    });
    await recorder.grantConsent();
    recorder.noteSpeech({
      speechId: 'bot-voice-1',
      speakerRole: 'bot',
      text: '',
      startedAtMs: 1000,
      completed: false,
    });
    recorder.noteSpeech({
      speechId: 'bot-text-1',
      speakerRole: 'bot',
      text: 'ありがとうございました。',
      startedAtMs: 1000,
      completed: true,
    });
    await recorder.flush();
    expect(repository.entries.map((entry) => entry.text)).toEqual([
      'ありがとうございました。',
    ]);
    expect(log).toHaveBeenCalledWith(
      expect.stringContaining(
        'Target page, context or browser has been closed',
      ),
    );
  });
});
