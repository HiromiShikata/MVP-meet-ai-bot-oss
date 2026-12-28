import { GoogleCredential } from '../entities/GoogleCredential';
import { MeetAccount } from '../entities/MeetAccount';
import { MeetControlsState } from '../entities/MeetControlsState';
import { MeetingSessionConfig } from '../entities/MeetingSessionConfig';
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
  recording: MeetingSessionConfig['recording'],
): MeetingSessionConfig => ({
  meetUrl: 'https://meet.google.com/abc-defg-hij',
  account,
  requireExistingDevice: false,
  maxDurationMs: 0,
  admissionTimeoutMs: 1000,
  recording,
  chatMessage: 'Please let us know if you do not want to be recorded.',
});

class ChatNoticeSupervisorSession implements MeetSessionRepository {
  launchCount = 0;
  closeCount = 0;
  postResult: 'posted' | 'not-confirmed' = 'not-confirmed';
  launch = async (): Promise<void> => {
    this.launchCount += 1;
  };
  signInIfNeeded = async (): Promise<MeetSignInResult> => 'already-signed-in';
  gotoPreJoin = async (): Promise<void> => undefined;
  disableMicAndCamera = async (): Promise<void> => undefined;
  disableCamera = async (): Promise<void> => undefined;
  detectJoinControls = async (): Promise<MeetControlsState> => ({
    existingDeviceJoinAvailable: false,
    loneJoinAvailable: false,
    plainJoinAvailable: true,
    askToJoinAvailable: false,
    otherParticipantCount: 1,
  });
  joinViaExistingDevice = async (): Promise<void> => undefined;
  joinViaLone = async (): Promise<void> => undefined;
  joinViaAskToJoin = async (): Promise<void> => undefined;
  joinViaPlainButton = async (): Promise<void> => undefined;
  waitForAdmission = async (): Promise<boolean> => true;
  postChatMessage = async (): Promise<'posted' | 'not-confirmed'> =>
    this.postResult;
  enableJapaneseCaptions = async (): Promise<void> => undefined;
  observeCaptions = async (): Promise<void> => undefined;
  isStillInCall = async (): Promise<boolean> => false;
  countOtherParticipants = async (): Promise<number | null> => 0;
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

const build = (
  session: ChatNoticeSupervisorSession,
  recorder: MeetingRecorder | null,
  events: string[],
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
    () => session.launchCount >= 2,
    0,
    0,
    recorder,
    new RecordingStopDecideUseCase(),
  );
};

describe('MeetingSuperviseUseCase chat notice outcome', () => {
  it('stops after one chat-notice-not-confirmed attempt and reports the event', async () => {
    const session = new ChatNoticeSupervisorSession();
    const events: string[] = [];
    const result = await build(session, new RecorderSpy(), events).run({
      config: config({
        outputFilePath: '/out/meet-recording.mp4',
        aloneStopMs: 600000,
        hardStopAtMs: null,
      }),
    });
    expect(session.launchCount).toBe(1);
    expect(
      events.filter((event) => event.includes('Chat notice not confirmed')),
    ).toHaveLength(1);
    expect(result).toEqual({ chatNoticeNotConfirmed: true });
  });

  it('reports false for a normal others-left recording ending', async () => {
    const session = new ChatNoticeSupervisorSession();
    session.postResult = 'posted';
    const events: string[] = [];
    const result = await build(session, new RecorderSpy(), events).run({
      config: config({
        outputFilePath: '/out/meet-recording.mp4',
        aloneStopMs: 0,
        hardStopAtMs: null,
      }),
    });
    expect(events.some((event) => event.includes('others-left'))).toBe(true);
    expect(result).toEqual({ chatNoticeNotConfirmed: false });
  });
});
