import { MeetingRecorder } from './adapter-interfaces/MeetingRecorder';
import { MeetSessionRepository } from './adapter-interfaces/MeetSessionRepository';
import { Sleeper } from './adapter-interfaces/Sleeper';
import { TranscriptRepository } from './adapter-interfaces/TranscriptRepository';
import { MeetingSuperviseUseCase } from './MeetingSuperviseUseCase';
import { MeetingJoinAndTranscribeUseCase } from './MeetingJoinAndTranscribeUseCase';
import { RecordingStopDecideUseCase } from './RecordingStopDecideUseCase';

class DepartureSession implements MeetSessionRepository {
  private participantCountIndex = 0;
  closeCount = 0;
  firstZeroAtMs: number | null = null;
  constructor(
    private readonly counts: (number | null)[],
    private readonly now: () => number,
  ) {}
  countOtherParticipants = async (): Promise<number | null> => {
    const count = this.counts[this.participantCountIndex] ?? null;
    if (count === 0 && this.firstZeroAtMs === null)
      this.firstZeroAtMs = this.now();
    this.participantCountIndex += 1;
    return count;
  };
  launch = async (): Promise<void> => undefined;
  signInIfNeeded = async (): Promise<'already-signed-in'> =>
    'already-signed-in';
  gotoPreJoin = async (): Promise<void> => undefined;
  disableMicAndCamera = async (): Promise<void> => undefined;
  disableCamera = async (): Promise<void> => undefined;
  detectJoinControls = async () => ({
    existingDeviceJoinAvailable: false,
    loneJoinAvailable: true,
    plainJoinAvailable: true,
    askToJoinAvailable: false,
    otherParticipantCount: 1,
  });
  joinViaExistingDevice = async (): Promise<void> => undefined;
  joinViaLone = async (): Promise<void> => undefined;
  joinViaPlainButton = async (): Promise<void> => undefined;
  joinViaAskToJoin = async (): Promise<void> => undefined;
  waitForAdmission = async (): Promise<boolean> => true;
  postChatMessage = async (): Promise<'posted'> => 'posted';
  enableJapaneseCaptions = async (): Promise<void> => undefined;
  observeCaptions = async (): Promise<void> => undefined;
  isStillInCall = async (): Promise<boolean> => true;
  close = async (): Promise<void> => {
    this.closeCount += 1;
  };
}

class DepartureRecorder implements MeetingRecorder {
  stopAtMs: number | null = null;
  constructor(private readonly now: () => number) {}
  start = async (): Promise<void> => undefined;
  stop = async (): Promise<void> => {
    this.stopAtMs = this.now();
  };
}

const config = {
  meetUrl: 'https://meet.google.com/abc-defg-hij',
  account: {
    key: 'example-a',
    email: 'bot-login',
    profileDir: '/fictional/profile',
    profileDirectoryName: 'fictional',
    requireExistingDeviceDefault: false,
    credentialDir: null,
    voiceConsentEnabled: true,
  },
  requireExistingDevice: false,
  maxDurationMs: 0,
  admissionTimeoutMs: 1000,
  chatMessage: null,
  recording: {
    outputFilePath: '/fictional/recording.mp4',
    aloneStopMs: 600000,
    hardStopAtMs: null,
  },
} as const;

describe('MeetingSuperviseUseCase departure stop', () => {
  const run = async (
    counts: (number | null)[],
    maxDurationMs = 15000,
    closingSpokenAtMs: number | null = null,
    countAt: ((nowMs: number) => number) | null = null,
  ): Promise<{ recorder: DepartureRecorder; session: DepartureSession }> => {
    let nowMs = 0;
    const session = new DepartureSession(counts, () => nowMs);
    if (countAt !== null)
      session.countOtherParticipants = async () => countAt(nowMs);
    const recorder = new DepartureRecorder(() => nowMs);
    const transcript: TranscriptRepository = {
      writeLine: () => undefined,
      event: () => undefined,
    };
    const join = {
      run: async () => ({
        outcome: 'transcribing' as const,
        detail: 'fictional meeting joined',
        otherParticipantCount: 1,
      }),
    } as unknown as MeetingJoinAndTranscribeUseCase;
    const sleeper: Sleeper = {
      sleep: async (milliseconds) => {
        nowMs += milliseconds;
      },
    };
    const supervise = Reflect.construct(MeetingSuperviseUseCase, [
      session,
      join,
      transcript,
      sleeper,
      () => nowMs,
      () => false,
      0,
      0,
      recorder,
      new RecordingStopDecideUseCase(),
      false,
      () => closingSpokenAtMs,
      1000,
    ]) as MeetingSuperviseUseCase;

    await supervise.run({ config: { ...config, maxDurationMs } });
    return { recorder, session };
  };

  it('stops within one second after the first sustained zero customer count', async () => {
    const { recorder, session } = await run([1, 0, 0, 0]);

    expect(session.firstZeroAtMs).not.toBeNull();
    expect(recorder.stopAtMs).not.toBeNull();
    expect(recorder.stopAtMs! - session.firstZeroAtMs!).toBeLessThanOrEqual(
      1000,
    );
  });

  it('does not stop for a momentary zero customer count', async () => {
    const { recorder, session } = await run([1, 0, 1, 1], 10000);

    expect(session.firstZeroAtMs).not.toBeNull();
    expect(recorder.stopAtMs).toBe(10000);
  });

  it('does not stop for an unreadable customer count', async () => {
    const { recorder, session } = await run([1, null, 1, 1], 10000);

    expect(session.firstZeroAtMs).toBeNull();
    expect(recorder.stopAtMs).toBe(10000);
  });

  it.each([
    ['before the closing was spoken', null, 20001],
    ['after the closing was just spoken', 19000, 20001],
    ['long after the closing was spoken', 1000, 20001],
    ['before the closing, on a poll boundary', null, 20000],
  ])(
    'stops within three seconds of the last participant leaving %s',
    async (_title, closingSpokenAtMs, leftAtMs) => {
      const { recorder } = await run([], 60000, closingSpokenAtMs, (nowMs) =>
        nowMs < leftAtMs ? 1 : 0,
      );

      expect(recorder.stopAtMs).toBeGreaterThanOrEqual(leftAtMs);
      expect(recorder.stopAtMs! - leftAtMs).toBeLessThanOrEqual(3000);
    },
  );

  it('does not stop on one failed reading after the closing was spoken', async () => {
    const { recorder } = await run(
      [1, null, 1, ...Array<number>(40).fill(1)],
      12000,
      -10000,
    );

    expect(recorder.stopAtMs).toBe(12000);
  });
});
