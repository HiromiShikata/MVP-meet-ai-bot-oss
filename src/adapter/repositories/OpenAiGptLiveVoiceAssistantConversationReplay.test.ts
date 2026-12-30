import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ConversationRecordUseCase } from '../../domain/usecases/ConversationRecordUseCase';
import { FileConversationLogRepository } from './FileConversationLogRepository';
import { GptLiveAudioTransport } from './GptLiveAudioTransport';
import { OpenAiGptLiveVoiceAssistantSessionRepository } from './OpenAiGptLiveVoiceAssistantSessionRepository';

class ReplayTransport implements GptLiveAudioTransport {
  handler: ((event: Record<string, unknown>) => void) | null = null;
  billedSeconds = (): number => 0;
  setOutputMuted = (): void => undefined;
  createSdpOffer = async (): Promise<string> => 'offer-sdp';
  applySdpAnswer = async (): Promise<void> => {
    this.handler?.({ type: 'session.started' });
  };
  sendEvent = (): void => undefined;
  onEvent = (handler: (event: Record<string, unknown>) => void): void => {
    this.handler = handler;
  };
  close = async (): Promise<void> => undefined;
}

type ReplayUtterance = {
  role: 'bot' | 'participant';
  voice: [number, number][];
  textFrom: number;
  textTo: number;
  sentences: string[];
};

const bot = (
  voice: [number, number][],
  lead: number,
  sentences: string[],
): ReplayUtterance => ({
  role: 'bot',
  voice,
  textFrom: voice[0][0] - lead,
  textTo: voice[voice.length - 1][1] - 0.8,
  sentences,
});

const participant = (
  voice: [number, number][],
  lag: number,
  tail: number,
  sentences: string[],
): ReplayUtterance => ({
  role: 'participant',
  voice,
  textFrom: voice[0][0] + lag,
  textTo: voice[voice.length - 1][1] + tail,
  sentences,
});

const utterances: ReplayUtterance[] = [
  bot([[1.81, 7.3]], 1.0, ['録画してもよろしいでしょうか。']),
  participant([[8.33, 12.1]], 1.6, 1.2, ['はい、', 'どちらも大丈夫です。']),
  bot(
    [
      [16.32, 20.1],
      [20.3, 24.39],
    ],
    2.5,
    ['ありがとうございます。', '最初の議題を始めます。'],
  ),
  participant([[25.13, 28.1]], 1.9, -0.3, ['在庫の', '件です。']),
  participant([[31.78, 34.6]], 1.4, 1.4, ['納期も', '知りたいです。']),
  bot([[36.36, 40.0]], 0.3, ['納期は来週です。']),
  participant([[41.03, 44.4]], 2.0, 1.5, ['費用は', 'いくらですか。']),
  participant(
    [
      [46.97, 48.8],
      [49.2, 51.39],
    ],
    1.5,
    1.0,
    ['それと、', '担当の方を教えてください。'],
  ),
  bot([[52.82, 56.2]], 3.0, ['担当は営業部です。']),
  participant([[57.35, 59.8]], 1.2, 0.9, ['分かりました。']),
  participant([[62.6, 66.1]], 1.7, 1.3, ['次の打ち合わせを', '決めたいです。']),
  bot([[69.21, 73.2]], 0.2, ['来週の月曜日はいかがでしょうか。']),
];

const START_MS = Date.parse('2026-01-05T01:00:00.000Z');

const events = (): { at: number; event: Record<string, unknown> }[] =>
  utterances
    .flatMap((utterance) => {
      const side = utterance.role === 'bot' ? 'output' : 'input';
      const step =
        utterance.sentences.length === 1
          ? 0
          : (utterance.textTo - utterance.textFrom) /
            (utterance.sentences.length - 1);
      return [
        ...utterance.voice.flatMap(([from, to]) => [
          { at: from, event: { type: `local.${side}_speech.started` } },
          { at: to, event: { type: `local.${side}_speech.stopped` } },
        ]),
        ...utterance.sentences.map((delta, index) => ({
          at: utterance.textFrom + step * index,
          event: { type: `session.${side}_transcript.delta`, delta },
        })),
      ];
    })
    .sort((a, b) => a.at - b.at);

describe('voice-led conversation replay', () => {
  it('follows the voice level for the frame and writes one line per utterance in start order', async () => {
    jest.useFakeTimers();
    const directory = await mkdtemp(join(tmpdir(), 'conversation-replay-'));
    try {
      jest.setSystemTime(START_MS);
      const seconds = () => (Date.now() - START_MS) / 1000;
      const frames: { at: number; name: string | null }[] = [];
      const captions: { at: number; speakerName: string; text: string }[] = [];
      const recorder = new ConversationRecordUseCase({
        repository: new FileConversationLogRepository(directory),
        screen: {
          showCaption: async (caption) => {
            captions.push({ at: seconds(), ...caption });
          },
          showActiveSpeaker: async (name) => {
            frames.push({ at: seconds(), name });
          },
        },
        sessionEventLog: null,
        botSpeakerName: '進行役ボット',
        now: () => Date.now(),
        log: jest.fn(),
        participantDirectory: {
          listOtherParticipantNames: async () => ['山田'],
          listActiveSpeakerNames: async () => [],
        },
      });
      const transport = new ReplayTransport();
      const session = new OpenAiGptLiveVoiceAssistantSessionRepository({
        fetch: async () =>
          new Response(JSON.stringify({ transport: { sdp: 'answer-sdp' } }), {
            status: 200,
          }),
        readApiKey: () => 'test-key',
        transport,
        logError: jest.fn(),
      });
      await session.open({ instructions: 'listen' });
      session.listenForSpeech(recorder.noteSpeech);

      let consentGiven = false;
      for (const { at, event } of events()) {
        if (!consentGiven && at > 14) {
          await jest.advanceTimersByTimeAsync(14000 - seconds() * 1000);
          recorder.noteRecordingStarted(Date.now());
          await recorder.grantConsent();
          consentGiven = true;
        }
        await jest.advanceTimersByTimeAsync(
          Math.round((at - seconds()) * 1000),
        );
        transport.handler?.(event);
        await jest.advanceTimersByTimeAsync(0);
      }
      await jest.advanceTimersByTimeAsync(
        Math.round((74.26 - seconds()) * 1000),
      );
      await recorder.flush();

      const expectedFrames: [string, number, number][] = [
        ['進行役ボット', 1.81, 7.3],
        ['山田', 8.33, 12.1],
        ['進行役ボット', 16.32, 24.39],
        ['山田', 25.13, 28.1],
        ['山田', 31.78, 34.6],
        ['進行役ボット', 36.36, 40.0],
        ['山田', 41.03, 44.4],
        ['山田', 46.97, 51.39],
        ['進行役ボット', 52.82, 56.2],
        ['山田', 57.35, 59.8],
        ['山田', 62.6, 66.1],
        ['進行役ボット', 69.21, 73.2],
      ];
      expect(frames.map((frame) => frame.name)).toEqual(
        expectedFrames.flatMap(([name]) => [name, null]),
      );
      expectedFrames.forEach(([, from, to], index) => {
        const on = frames[index * 2].at;
        const off = frames[index * 2 + 1].at;
        expect(on).toBeGreaterThanOrEqual(from - 0.001);
        expect(on).toBeLessThanOrEqual(from + 1);
        expect(off).toBeGreaterThanOrEqual(to - 0.001);
        expect(off).toBeLessThanOrEqual(to + 1);
      });

      for (const utterance of utterances.filter((u) => u.role === 'bot')) {
        const caption = captions.find((c) =>
          c.text.startsWith(utterance.sentences[0]),
        );
        expect(caption?.at).toBeGreaterThanOrEqual(
          utterance.voice[0][0] - 0.001,
        );
      }

      const transcript = await readFile(
        join(directory, 'transcript.txt'),
        'utf8',
      );
      expect(transcript).toBe(
        [
          '[2026-01-05T01:00:01.810Z] 進行役ボット: 録画してもよろしいでしょうか。',
          '[2026-01-05T01:00:08.330Z] 山田: はい、どちらも大丈夫です。',
          '[2026-01-05T01:00:16.320Z / 00:00:02] 進行役ボット: ありがとうございます。最初の議題を始めます。',
          '[2026-01-05T01:00:25.130Z / 00:00:11] 山田: 在庫の件です。',
          '[2026-01-05T01:00:31.780Z / 00:00:17] 山田: 納期も知りたいです。',
          '[2026-01-05T01:00:36.360Z / 00:00:22] 進行役ボット: 納期は来週です。',
          '[2026-01-05T01:00:41.030Z / 00:00:27] 山田: 費用はいくらですか。',
          '[2026-01-05T01:00:46.970Z / 00:00:32] 山田: それと、担当の方を教えてください。',
          '[2026-01-05T01:00:52.820Z / 00:00:38] 進行役ボット: 担当は営業部です。',
          '[2026-01-05T01:00:57.350Z / 00:00:43] 山田: 分かりました。',
          '[2026-01-05T01:01:02.600Z / 00:00:48] 山田: 次の打ち合わせを決めたいです。',
          '[2026-01-05T01:01:09.210Z / 00:00:55] 進行役ボット: 来週の月曜日はいかがでしょうか。',
          '',
        ].join('\n'),
      );
    } finally {
      jest.useRealTimers();
      await rm(directory, { recursive: true, force: true });
    }
  });
});
