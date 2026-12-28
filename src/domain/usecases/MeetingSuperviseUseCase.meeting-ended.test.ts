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

class DropSession implements MeetSessionRepository {
  launchCount = 0;
  closeCount = 0;
  joinViaPlainButtonCount = 0;
  postedMessages: string[] = [];
  inCallCheckCount = 0;
  private inCallCheckIndex = 0;

  constructor(private readonly inCallPattern: boolean[] = [false]) {}

  launch = async (): Promise<void> => {
    this.launchCount += 1;
  };
  signInIfNeeded = async (): Promise<MeetSignInResult> => 'already-signed-in';
  gotoPreJoin = async (): Promise<void> => undefined;
  disableMicAndCamera = async (): Promise<void> => undefined;
  disableCamera = async (): Promise<void> => undefined;
  detectJoinControls = async (): Promise<MeetControlsState> => ({
    existingDeviceJoinAvailable: false,
    loneJoinAvailable: true,
    plainJoinAvailable: true,
    askToJoinAvailable: false,
    otherParticipantCount: 1,
  });
  joinViaExistingDevice = async (): Promise<void> => undefined;
  joinViaLone = async (): Promise<void> => undefined;
  joinViaAskToJoin = async (): Promise<void> => undefined;
  joinViaPlainButton = async (): Promise<void> => {
    this.joinViaPlainButtonCount += 1;
  };
  waitForAdmission = async (): Promise<boolean> => true;
  postChatMessage = async (
    text: string,
  ): Promise<'posted' | 'not-confirmed'> => {
    this.postedMessages.push(text);
    return 'posted';
  };
  enableJapaneseCaptions = async (): Promise<void> => undefined;
  observeCaptions = async (): Promise<void> => undefined;
  isStillInCall = async (): Promise<boolean> => {
    this.inCallCheckCount += 1;
    const result =
      this.inCallPattern[this.inCallCheckIndex % this.inCallPattern.length];
    this.inCallCheckIndex += 1;
    return result;
  };
  countOtherParticipants = async (): Promise<number | null> => 1;
  close = async (): Promise<void> => {
    this.closeCount += 1;
  };
}

class RecorderSpy implements MeetingRecorder {
  stopCount = 0;
  start = async (): Promise<void> => undefined;
  stop = async (): Promise<void> => {
    this.stopCount += 1;
  };
}

const account: MeetAccount = {
  key: 'example-a',
  email: 'account-a@example.com',
  profileDir: '/p',
  profileDirectoryName: 'example-a',
  requireExistingDeviceDefault: false,
  credentialDir: null,
  voiceConsentEnabled: false,
};
const credentials: GoogleCredentialRepository = {
  get: async (): Promise<GoogleCredential> => ({
    email: account.email,
    password: null,
    totpSecret: null,
  }),
};
const config = (
  recording: RecordingConfig | null,
  chatMessage: string | null = null,
): MeetingSessionConfig =>
  Object.assign(
    {
      meetUrl: 'https://meet.google.com/abc-defg-hij',
      account,
      requireExistingDevice: false,
      maxDurationMs: 0,
      admissionTimeoutMs: 1000,
      recording,
    },
    { chatMessage },
  );

const build = (
  session: DropSession,
  recorder: RecorderSpy,
  events: string[] = [],
  shouldStop: () => boolean = () => session.launchCount >= 2,
): MeetingSuperviseUseCase => {
  const transcript: TranscriptRepository = {
    writeLine: () => undefined,
    event: (message) => events.push(message),
  };
  return new MeetingSuperviseUseCase(
    session,
    new MeetingJoinAndTranscribeUseCase(
      session,
      credentials,
      transcript,
      new MeetJoinDecideUseCase(),
      recorder,
    ),
    transcript,
    { sleep: async (): Promise<void> => undefined } satisfies Sleeper,
    () => 0,
    shouldStop,
    0,
    0,
    recorder,
    new RecordingStopDecideUseCase(),
  );
};

describe('MeetingSuperviseUseCase meeting-ended condition', () => {
  it('stops recording after three consecutive false in-call samples', async () => {
    const session = new DropSession();
    const recorder = new RecorderSpy();
    const events: string[] = [];
    await build(session, recorder, events).run({
      config: config({
        outputFilePath: '/out/meet-recording.mp4',
        aloneStopMs: 600000,
        hardStopAtMs: null,
      }),
    });
    expect(session.launchCount).toBe(1);
    expect(session.closeCount).toBe(1);
    expect(recorder.stopCount).toBe(1);
    expect(session.inCallCheckCount).toBe(3);
    expect(events.some((event) => event.includes('meeting-ended'))).toBe(true);
  });

  it('does not stop with meeting-ended when false samples are interrupted by true', async () => {
    const session = new DropSession([false, false, true]);
    const recorder = new RecorderSpy();
    const events: string[] = [];
    await build(
      session,
      recorder,
      events,
      () => session.inCallCheckCount >= 9,
    ).run({
      config: config({
        outputFilePath: '/out/meet-recording.mp4',
        aloneStopMs: 600000,
        hardStopAtMs: null,
      }),
    });
    expect(session.launchCount).toBe(1);
    expect(session.inCallCheckCount).toBeGreaterThanOrEqual(9);
    expect(recorder.stopCount).toBe(1);
    expect(events.some((event) => event.includes('meeting-ended'))).toBe(false);
  });

  it('keeps rejoining after a drop when recording is disabled', async () => {
    const session = new DropSession();
    const recorder = new RecorderSpy();
    await new MeetingSuperviseUseCase(
      session,
      new MeetingJoinAndTranscribeUseCase(
        session,
        credentials,
        { writeLine: () => undefined, event: () => undefined },
        new MeetJoinDecideUseCase(),
        null,
      ),
      { writeLine: () => undefined, event: () => undefined },
      { sleep: async (): Promise<void> => undefined },
      () => 0,
      () => session.launchCount >= 2,
      0,
      0,
      recorder,
      new RecordingStopDecideUseCase(),
    ).run({ config: config(null, 'notice') });
    expect(session.launchCount).toBe(2);
    expect(recorder.stopCount).toBe(0);
    expect(session.postedMessages).toEqual(['notice']);
  });
});
