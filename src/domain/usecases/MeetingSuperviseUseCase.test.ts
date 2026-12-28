import { GoogleCredential } from '../entities/GoogleCredential';
import { MeetAccount } from '../entities/MeetAccount';
import { MeetControlsState } from '../entities/MeetControlsState';
import { MeetingSessionConfig } from '../entities/MeetingSessionConfig';
import { RecordingConfig } from '../entities/RecordingConfig';
import { GoogleCredentialRepository } from './adapter-interfaces/GoogleCredentialRepository';
import { MeetingRecorder } from './adapter-interfaces/MeetingRecorder';
import {
  MeetSessionRepository,
  MeetSignInResult,
} from './adapter-interfaces/MeetSessionRepository';
import { Sleeper } from './adapter-interfaces/Sleeper';
import { TranscriptRepository } from './adapter-interfaces/TranscriptRepository';
import { MeetingJoinAndTranscribeUseCase } from './MeetingJoinAndTranscribeUseCase';
import { MeetingSuperviseUseCase } from './MeetingSuperviseUseCase';
import { MeetJoinDecideUseCase } from './MeetJoinDecideUseCase';
import { RecordingStopDecideUseCase } from './RecordingStopDecideUseCase';

class FakeSupervisedSession implements MeetSessionRepository {
  launchCount = 0;
  joinViaExistingDeviceCount = 0;
  joinViaLoneCount = 0;
  callOrder: string[] = [];
  private inCallChecks = 0;

  constructor(
    private readonly controls: MeetControlsState,
    private readonly admitted = true,
    private readonly inCallChecksBeforeDrop = 0,
  ) {}

  launch = async (): Promise<void> => {
    this.launchCount += 1;
  };
  countOtherParticipants = async (): Promise<number | null> => null;
  joinViaAskToJoin = async (): Promise<void> => undefined;
  joinViaPlainButton = async (): Promise<void> => undefined;
  signInIfNeeded = async (): Promise<MeetSignInResult> => 'already-signed-in';
  gotoPreJoin = async (): Promise<void> => undefined;
  disableMicAndCamera = async (): Promise<void> => undefined;
  disableCamera = async (): Promise<void> => undefined;
  detectJoinControls = async (): Promise<MeetControlsState> => this.controls;
  joinViaExistingDevice = async (): Promise<void> => {
    this.joinViaExistingDeviceCount += 1;
  };
  joinViaLone = async (): Promise<void> => {
    this.joinViaLoneCount += 1;
  };
  waitForAdmission = async (): Promise<boolean> => this.admitted;
  postChatMessage = async (): Promise<'posted' | 'not-confirmed'> => 'posted';
  enableJapaneseCaptions = async (): Promise<void> => undefined;
  observeCaptions = async (): Promise<void> => undefined;
  isStillInCall = async (): Promise<boolean> => {
    this.inCallChecks += 1;
    return this.inCallChecks <= this.inCallChecksBeforeDrop;
  };
  close = async (): Promise<void> => {
    this.callOrder.push('close');
  };
}

const account: MeetAccount = {
  key: 'example-a',
  email: 'e',
  profileDir: '/p',
  profileDirectoryName: null,
  requireExistingDeviceDefault: true,
  credentialDir: null,
  voiceConsentEnabled: false,
};
const credentialRepository: GoogleCredentialRepository = {
  get: async (): Promise<GoogleCredential> => ({
    email: 'e',
    password: null,
    totpSecret: null,
  }),
};
const silentTranscript: TranscriptRepository = {
  writeLine: () => undefined,
  event: () => undefined,
};

const configWith = (requireExistingDevice: boolean): MeetingSessionConfig => ({
  meetUrl: 'https://meet.google.com/abc-defg-hij',
  account,
  requireExistingDevice,
  maxDurationMs: 0,
  admissionTimeoutMs: 1000,
  recording: null,
  chatMessage: null,
});

const buildSupervisor = (
  session: MeetSessionRepository,
  requireExistingDevice: boolean,
  stopAfterLaunches: number,
): MeetingSuperviseUseCase => {
  const clock = { value: 0 };
  const sleeper: Sleeper = {
    sleep: async (milliseconds) => {
      clock.value += milliseconds;
    },
  };
  const joinAndTranscribe = new MeetingJoinAndTranscribeUseCase(
    session,
    credentialRepository,
    silentTranscript,
    new MeetJoinDecideUseCase(),
    null,
  );
  return new MeetingSuperviseUseCase(
    session,
    joinAndTranscribe,
    silentTranscript,
    sleeper,
    () => clock.value,
    () => (session as FakeSupervisedSession).launchCount >= stopAfterLaunches,
    10,
    10,
    null,
    new RecordingStopDecideUseCase(),
  );
};

describe('MeetingSuperviseUseCase', () => {
  it('never lone-rejoins across retries when require-existing-device is set and only lone join is available', async () => {
    const session = new FakeSupervisedSession({
      existingDeviceJoinAvailable: false,
      loneJoinAvailable: true,
      plainJoinAvailable: false,
      askToJoinAvailable: false,
      otherParticipantCount: null,
    });
    await buildSupervisor(session, true, 3).run({
      config: configWith(true),
    });
    expect(session.launchCount).toBe(3);
    expect(session.joinViaLoneCount).toBe(0);
    expect(session.joinViaExistingDeviceCount).toBe(0);
  });

  it('rejoins via the existing device only after a drop when require-existing-device is set', async () => {
    const session = new FakeSupervisedSession(
      {
        existingDeviceJoinAvailable: true,
        loneJoinAvailable: false,
        plainJoinAvailable: false,
        askToJoinAvailable: false,
        otherParticipantCount: null,
      },
      true,
      1,
    );
    await buildSupervisor(session, true, 3).run({
      config: configWith(true),
    });
    expect(session.launchCount).toBe(3);
    expect(session.joinViaExistingDeviceCount).toBe(3);
    expect(session.joinViaLoneCount).toBe(0);
  });

  it('lone-joins when require-existing-device is not set and only lone join is available', async () => {
    const session = new FakeSupervisedSession(
      {
        existingDeviceJoinAvailable: false,
        loneJoinAvailable: true,
        plainJoinAvailable: false,
        askToJoinAvailable: false,
        otherParticipantCount: null,
      },
      true,
      1,
    );
    await buildSupervisor(session, false, 2).run({
      config: configWith(false),
    });
    expect(session.joinViaLoneCount).toBeGreaterThanOrEqual(1);
    expect(session.joinViaExistingDeviceCount).toBe(0);
  });

  it('never touches the recorder nor the stop rule when recording is null', async () => {
    const session = new FakeSupervisedSession(
      {
        existingDeviceJoinAvailable: true,
        loneJoinAvailable: false,
        plainJoinAvailable: false,
        askToJoinAvailable: false,
        otherParticipantCount: null,
      },
      true,
      1,
    );
    const recorder = new RecordingSpy();
    const stopDecide = new RecordingStopDecideUseCase();
    const stopDecideRun = jest.spyOn(stopDecide, 'run');
    const clock = { value: 0 };
    const joinAndTranscribe = new MeetingJoinAndTranscribeUseCase(
      session,
      credentialRepository,
      silentTranscript,
      new MeetJoinDecideUseCase(),
      recorder,
    );
    const supervisor = new MeetingSuperviseUseCase(
      session,
      joinAndTranscribe,
      silentTranscript,
      {
        sleep: async (milliseconds) => {
          clock.value += milliseconds;
        },
      },
      () => clock.value,
      () => session.launchCount >= 2,
      10,
      10,
      recorder,
      stopDecide,
    );
    await supervisor.run({ config: configWith(true) });
    expect(session.launchCount).toBe(2);
    expect(recorder.startCount).toBe(0);
    expect(recorder.stopCount).toBe(0);
    expect(stopDecideRun).not.toHaveBeenCalled();
  });

  it('passes the profile directory name to launch', async () => {
    const launches: [string, string | null][] = [];
    const session = new RecordingScriptedSession(
      { clock: { value: 0 }, launches },
      () => plainControls(2),
    );
    const harness = buildRecordingHarness(session, {
      stopAfterLaunches: 1,
    });
    await harness.supervisor.run({
      config: {
        ...recordingConfigWith({ hardStopAtMs: null }),
        account: { ...account, profileDirectoryName: 'example-a' },
        maxDurationMs: 0,
      },
    });
    expect(launches).toEqual([['/p', 'example-a']]);
  });

  it('passes a null profile directory name to launch without recording', async () => {
    const launches: [string, string | null][] = [];
    const session = new RecordingScriptedSession(
      { clock: { value: 0 }, launches },
      () => plainControls(2),
    );
    const harness = buildRecordingHarness(session, {
      stopAfterLaunches: 1,
    });
    await harness.supervisor.run({ config: configWith(false) });
    expect(launches).toEqual([['/p', null]]);
    expect(harness.recorder.stopCount).toBe(0);
  });

  it('allows one successful join and monitors the dropped call when rejoin is disabled', async () => {
    const session = new FakeSupervisedSession(
      {
        existingDeviceJoinAvailable: true,
        loneJoinAvailable: false,
        plainJoinAvailable: false,
        askToJoinAvailable: false,
        otherParticipantCount: null,
      },
      true,
      1,
    );
    const clock = { value: 0 };
    const events: string[] = [];
    const transcript: TranscriptRepository = {
      writeLine: () => undefined,
      event: (message) => events.push(message),
    };
    const joinAndTranscribe = new MeetingJoinAndTranscribeUseCase(
      session,
      credentialRepository,
      transcript,
      new MeetJoinDecideUseCase(),
      null,
    );
    const supervisor = Reflect.construct(MeetingSuperviseUseCase, [
      session,
      joinAndTranscribe,
      transcript,
      {
        sleep: async (milliseconds: number) => {
          clock.value += milliseconds;
        },
      },
      () => clock.value,
      () => session.launchCount >= 2,
      10,
      10,
      null,
      new RecordingStopDecideUseCase(),
      false,
    ]) as MeetingSuperviseUseCase;

    await expect(
      supervisor.run({ config: configWith(true) }),
    ).resolves.toBeDefined();
    expect(session.launchCount).toBe(1);
    expect(session.joinViaExistingDeviceCount).toBe(1);
    expect(events).not.toContain('Rejoin attempt 2.');
  });

  it('stops the recorder before closing the session when rejoin is disabled', async () => {
    const session = new FakeSupervisedSession(
      {
        existingDeviceJoinAvailable: true,
        loneJoinAvailable: false,
        plainJoinAvailable: false,
        askToJoinAvailable: false,
        otherParticipantCount: null,
      },
      true,
      1,
    );
    const recorder = new RecordingSpy(session.callOrder);
    const joinAndTranscribe = new MeetingJoinAndTranscribeUseCase(
      session,
      credentialRepository,
      silentTranscript,
      new MeetJoinDecideUseCase(),
      recorder,
    );
    const supervisor = Reflect.construct(MeetingSuperviseUseCase, [
      session,
      joinAndTranscribe,
      silentTranscript,
      { sleep: async (): Promise<void> => undefined },
      () => 0,
      () => false,
      10,
      10,
      recorder,
      new RecordingStopDecideUseCase(),
      false,
    ]) as MeetingSuperviseUseCase;

    await supervisor.run({ config: recordingConfigWith({}) });

    expect(session.callOrder).toEqual(['stop', 'close']);
  });

  it('makes only one launch when the first join is refused and rejoin is disabled', async () => {
    const session = new FakeSupervisedSession({
      existingDeviceJoinAvailable: false,
      loneJoinAvailable: false,
      plainJoinAvailable: false,
      askToJoinAvailable: false,
      otherParticipantCount: null,
    });
    const clock = { value: 0 };
    const transcript: TranscriptRepository = {
      writeLine: () => undefined,
      event: () => undefined,
    };
    const joinAndTranscribe = new MeetingJoinAndTranscribeUseCase(
      session,
      credentialRepository,
      transcript,
      new MeetJoinDecideUseCase(),
      null,
    );
    const supervisor = Reflect.construct(MeetingSuperviseUseCase, [
      session,
      joinAndTranscribe,
      transcript,
      {
        sleep: async (milliseconds: number) => {
          clock.value += milliseconds;
        },
      },
      () => clock.value,
      () => session.launchCount >= 2,
      10,
      10,
      null,
      new RecordingStopDecideUseCase(),
      false,
    ]) as MeetingSuperviseUseCase;

    await supervisor.run({ config: configWith(true) });
    expect(session.launchCount).toBe(1);
    expect(session.joinViaExistingDeviceCount).toBe(0);
    expect(session.joinViaLoneCount).toBe(0);
  });

  it('rejoins after a drop when rejoin is explicitly enabled', async () => {
    const session = new FakeSupervisedSession(
      {
        existingDeviceJoinAvailable: true,
        loneJoinAvailable: false,
        plainJoinAvailable: false,
        askToJoinAvailable: false,
        otherParticipantCount: null,
      },
      true,
      1,
    );
    const clock = { value: 0 };
    const transcript: TranscriptRepository = {
      writeLine: () => undefined,
      event: () => undefined,
    };
    const joinAndTranscribe = new MeetingJoinAndTranscribeUseCase(
      session,
      credentialRepository,
      transcript,
      new MeetJoinDecideUseCase(),
      null,
    );
    const supervisor = Reflect.construct(MeetingSuperviseUseCase, [
      session,
      joinAndTranscribe,
      transcript,
      {
        sleep: async (milliseconds: number) => {
          clock.value += milliseconds;
        },
      },
      () => clock.value,
      () => session.launchCount >= 2,
      10,
      10,
      null,
      new RecordingStopDecideUseCase(),
      true,
    ]) as MeetingSuperviseUseCase;

    await supervisor.run({ config: configWith(true) });
    expect(session.launchCount).toBe(2);
    expect(session.joinViaExistingDeviceCount).toBe(2);
  });
});

const plainControls = (otherParticipantCount: number): MeetControlsState => ({
  existingDeviceJoinAvailable: false,
  loneJoinAvailable: false,
  plainJoinAvailable: true,
  askToJoinAvailable: false,
  otherParticipantCount,
});

const recordingConfigWith = (
  recording: Partial<RecordingConfig>,
): MeetingSessionConfig => ({
  ...configWith(false),
  recording: {
    outputFilePath: '/out/meet-recording.mp4',
    aloneStopMs: 60000,
    hardStopAtMs: null,
    ...recording,
  },
});

class RecordingSpy implements MeetingRecorder {
  startCount = 0;
  stopCount = 0;
  stopError: Error | null = null;
  constructor(private readonly callOrder: string[] = []) {}
  start = async (): Promise<void> => {
    this.startCount += 1;
  };
  stop = async (): Promise<void> => {
    this.stopCount += 1;
    this.callOrder.push('stop');
    if (this.stopError !== null) {
      throw this.stopError;
    }
  };
}

class RecordingScriptedSession implements MeetSessionRepository {
  launchCount = 0;
  joinViaPlainButtonCount = 0;
  private attemptIndex = 0;
  private checksInAttempt = 0;
  countOtherParticipantsCalls = 0;
  disableCamera = async (): Promise<void> => undefined;

  constructor(
    readonly shared: {
      clock: { value: number };
      launches?: [string, string | null][];
    },
    private readonly controlsForAttempt: (attempt: number) => MeetControlsState,
    private readonly inCallChecksForAttempt: (attempt: number) => number = () =>
      Number.POSITIVE_INFINITY,
    private readonly countInCall: (nowMs: number) => number | null = () => null,
  ) {}

  launch = async (
    profileDir: string,
    profileDirectoryName: string | null,
  ): Promise<void> => {
    this.launchCount += 1;
    this.attemptIndex += 1;
    this.checksInAttempt = 0;
    this.shared.launches?.push([profileDir, profileDirectoryName]);
  };
  signInIfNeeded = async (): Promise<MeetSignInResult> => 'already-signed-in';
  gotoPreJoin = async (): Promise<void> => undefined;
  disableMicAndCamera = async (): Promise<void> => undefined;
  detectJoinControls = async (): Promise<MeetControlsState> =>
    this.controlsForAttempt(this.attemptIndex);
  joinViaExistingDevice = async (): Promise<void> => undefined;
  joinViaLone = async (): Promise<void> => undefined;
  joinViaAskToJoin = async (): Promise<void> => undefined;
  joinViaPlainButton = async (): Promise<void> => {
    this.joinViaPlainButtonCount += 1;
  };
  waitForAdmission = async (): Promise<boolean> => true;
  postChatMessage = async (): Promise<'posted' | 'not-confirmed'> => 'posted';
  enableJapaneseCaptions = async (): Promise<void> => undefined;
  observeCaptions = async (): Promise<void> => undefined;
  isStillInCall = async (): Promise<boolean> => {
    this.checksInAttempt += 1;
    return (
      this.checksInAttempt <= this.inCallChecksForAttempt(this.attemptIndex)
    );
  };
  countOtherParticipants = async (): Promise<number | null> => {
    this.countOtherParticipantsCalls += 1;
    return this.countInCall(this.shared.clock.value);
  };
  close = async (): Promise<void> => undefined;
}

const buildRecordingHarness = (
  session: RecordingScriptedSession,
  options: {
    stopAfterLaunches: number;
    shouldStopOverride?: () => boolean;
    recorder?: RecordingSpy;
    events?: string[];
  },
): {
  supervisor: MeetingSuperviseUseCase;
  recorder: RecordingSpy;
  events: string[];
  clock: { value: number };
} => {
  const clock = session.shared.clock;
  const recorder = options.recorder ?? new RecordingSpy();
  const events = options.events ?? [];
  const transcript: TranscriptRepository = {
    writeLine: () => undefined,
    event: (message) => events.push(message),
  };
  const joinAndTranscribe = new MeetingJoinAndTranscribeUseCase(
    session,
    credentialRepository,
    transcript,
    new MeetJoinDecideUseCase(),
    recorder,
  );
  const supervisor = new MeetingSuperviseUseCase(
    session,
    joinAndTranscribe,
    transcript,
    {
      sleep: async (milliseconds) => {
        clock.value += milliseconds;
      },
    },
    () => clock.value,
    options.shouldStopOverride ??
      (() =>
        session.launchCount >= options.stopAfterLaunches ||
        clock.value > 10 * 60 * 60 * 1000),
    10000,
    10000,
    recorder,
    new RecordingStopDecideUseCase(),
  );
  return { supervisor, recorder, events, clock };
};

const newSession = (
  controlsForAttempt: (attempt: number) => MeetControlsState,
  inCallChecksForAttempt?: (attempt: number) => number,
  countInCall?: (nowMs: number) => number | null,
): RecordingScriptedSession =>
  new RecordingScriptedSession(
    { clock: { value: 0 } },
    controlsForAttempt,
    inCallChecksForAttempt,
    countInCall,
  );

describe('MeetingSuperviseUseCase recording', () => {
  it('starts the recorder through the join flow and stops it once at the end', async () => {
    const session = newSession(
      () => plainControls(2),
      () => 1,
    );
    const { supervisor, recorder } = buildRecordingHarness(session, {
      stopAfterLaunches: 1,
    });
    await supervisor.run({ config: recordingConfigWith({}) });
    expect(session.joinViaPlainButtonCount).toBe(1);
    expect(recorder.startCount).toBe(1);
    expect(recorder.stopCount).toBe(1);
  });

  it('stops once the other participants have been gone for aloneStopMs, measured from the last in-call sighting', async () => {
    const session = newSession(
      () => plainControls(2),
      undefined,
      (nowMs) => (nowMs < 40000 ? 1 : 0),
    );
    const { supervisor, recorder, events, clock } = buildRecordingHarness(
      session,
      { stopAfterLaunches: 50 },
    );
    await supervisor.run({
      config: recordingConfigWith({ aloneStopMs: 60000 }),
    });
    expect(session.launchCount).toBe(1);
    expect(clock.value).toBeGreaterThanOrEqual(95000);
    expect(clock.value).toBeLessThanOrEqual(110000);
    expect(events.some((event) => event.includes('others-left'))).toBe(true);
    expect(recorder.stopCount).toBe(1);
  });

  it('stops aloneStopMs after the attempt result when in-call counts are unknown', async () => {
    const session = newSession(() => plainControls(2));
    const { supervisor, recorder, events, clock } = buildRecordingHarness(
      session,
      { stopAfterLaunches: 50 },
    );
    await supervisor.run({
      config: recordingConfigWith({ aloneStopMs: 60000 }),
    });
    expect(clock.value).toBeGreaterThanOrEqual(60000);
    expect(clock.value).toBeLessThanOrEqual(70000);
    expect(events.some((event) => event.includes('others-left'))).toBe(true);
    expect(recorder.stopCount).toBe(1);
  });

  it('keeps the last sighting across attempts and stops from the attempt boundaries', async () => {
    const session = newSession(
      (attempt) => plainControls(attempt === 1 ? 2 : 0),
      () => Number.POSITIVE_INFINITY,
    );
    const { supervisor, recorder, events, clock } = buildRecordingHarness(
      session,
      { stopAfterLaunches: 50 },
    );
    await supervisor.run({
      config: recordingConfigWith({ aloneStopMs: 60000 }),
    });
    expect(session.launchCount).toBeLessThan(50);
    expect(clock.value).toBeGreaterThanOrEqual(60000);
    expect(clock.value).toBeLessThanOrEqual(80000);
    expect(events.some((event) => event.includes('others-left'))).toBe(true);
    expect(recorder.stopCount).toBe(1);
  });

  it('never stops for others-left before any other participant was seen', async () => {
    const session = newSession(() => plainControls(0));
    const { supervisor, recorder, events, clock } = buildRecordingHarness(
      session,
      { stopAfterLaunches: 9 },
    );
    await supervisor.run({
      config: recordingConfigWith({ aloneStopMs: 60000 }),
    });
    expect(session.launchCount).toBe(9);
    expect(clock.value).toBeGreaterThan(60000);
    expect(events.some((event) => event.includes('others-left'))).toBe(false);
    expect(session.joinViaPlainButtonCount).toBe(0);
    expect(recorder.stopCount).toBe(1);
  });

  it('stops at the hard stop while in the call', async () => {
    const session = newSession(
      () => plainControls(2),
      undefined,
      () => 2,
    );
    const { supervisor, recorder, events, clock } = buildRecordingHarness(
      session,
      { stopAfterLaunches: 50 },
    );
    await supervisor.run({
      config: recordingConfigWith({ hardStopAtMs: 30000 }),
    });
    expect(session.launchCount).toBe(1);
    expect(clock.value).toBeGreaterThanOrEqual(30000);
    expect(clock.value).toBeLessThanOrEqual(40000);
    expect(events.some((event) => event.includes('hard-stop-reached'))).toBe(
      true,
    );
    expect(recorder.stopCount).toBe(1);
  });

  it('does not start any attempt when the hard stop is already reached', async () => {
    const session = newSession(() => plainControls(2));
    const { supervisor, recorder, events } = buildRecordingHarness(session, {
      stopAfterLaunches: 50,
    });
    await supervisor.run({ config: recordingConfigWith({ hardStopAtMs: 0 }) });
    expect(session.launchCount).toBe(0);
    expect(events.some((event) => event.includes('hard-stop-reached'))).toBe(
      true,
    );
    expect(recorder.stopCount).toBe(1);
  });

  it('stops at the hard stop during the backoff between attempts', async () => {
    const session = newSession(() => plainControls(0));
    const { supervisor, recorder, events, clock } = buildRecordingHarness(
      session,
      { stopAfterLaunches: 50 },
    );
    await supervisor.run({
      config: recordingConfigWith({ hardStopAtMs: 5000 }),
    });
    expect(session.launchCount).toBe(1);
    expect(clock.value).toBeLessThan(10000);
    expect(events.some((event) => event.includes('hard-stop-reached'))).toBe(
      true,
    );
    expect(recorder.stopCount).toBe(1);
  });

  it('awaits recorder stop exactly once when shouldStop ends the run', async () => {
    const session = newSession(
      () => plainControls(2),
      () => 1,
    );
    const { supervisor, recorder } = buildRecordingHarness(session, {
      stopAfterLaunches: 2,
    });
    await supervisor.run({ config: recordingConfigWith({}) });
    expect(recorder.stopCount).toBe(1);
  });

  it('awaits recorder stop exactly once when max duration ends the run', async () => {
    const session = newSession(() => plainControls(0));
    const { supervisor, recorder, events } = buildRecordingHarness(session, {
      stopAfterLaunches: 1000,
    });
    await supervisor.run({
      config: { ...recordingConfigWith({}), maxDurationMs: 25000 },
    });
    expect(events.some((event) => event.includes('max duration'))).toBe(true);
    expect(recorder.stopCount).toBe(1);
  });

  it('awaits recorder stop exactly once when an error is thrown out of the run', async () => {
    const session = newSession(() => plainControls(2));
    const harness = buildRecordingHarness(session, {
      stopAfterLaunches: 1,
      shouldStopOverride: () => {
        throw new Error('boom');
      },
    });
    await expect(
      harness.supervisor.run({ config: recordingConfigWith({}) }),
    ).rejects.toThrow('boom');
    expect(harness.recorder.stopCount).toBe(1);
  });

  it('logs a failing recorder stop as an event and does not throw', async () => {
    const session = newSession(
      () => plainControls(2),
      () => 1,
    );
    const recorder = new RecordingSpy();
    recorder.stopError = new Error('finalize exploded');
    const { supervisor, events } = buildRecordingHarness(session, {
      stopAfterLaunches: 1,
      recorder,
    });
    await expect(
      supervisor.run({ config: recordingConfigWith({}) }),
    ).resolves.toEqual({ chatNoticeNotConfirmed: false });
    expect(recorder.stopCount).toBe(1);
    expect(events.some((event) => event.includes('finalize exploded'))).toBe(
      true,
    );
  });

  it('still stops the recorder when stop is requested before any attempt', async () => {
    const session = newSession(() => plainControls(2));
    const { supervisor, recorder } = buildRecordingHarness(session, {
      stopAfterLaunches: 1,
      shouldStopOverride: () => true,
    });
    await supervisor.run({ config: recordingConfigWith({}) });
    expect(session.launchCount).toBe(0);
    expect(recorder.stopCount).toBe(1);
  });
});
