import { GoogleCredential } from '../entities/GoogleCredential';
import { MeetAccount } from '../entities/MeetAccount';
import { MeetControlsState } from '../entities/MeetControlsState';
import { MeetingSessionConfig } from '../entities/MeetingSessionConfig';
import { TranscriptLine } from '../entities/TranscriptLine';
import { GoogleCredentialRepository } from './adapter-interfaces/GoogleCredentialRepository';
import {
  MeetSessionRepository,
  MeetSignInResult,
} from './adapter-interfaces/MeetSessionRepository';
import { TranscriptRepository } from './adapter-interfaces/TranscriptRepository';
import { MeetingRecorder } from './adapter-interfaces/MeetingRecorder';
import { MeetingJoinAndTranscribeUseCase } from './MeetingJoinAndTranscribeUseCase';
import { MeetJoinDecideUseCase } from './MeetJoinDecideUseCase';

const approvedChatNotice =
  'Example notice: this meeting is recorded and transcribed for minutes. Please tell the host if you prefer not to be recorded.';

const account: MeetAccount = {
  key: 'example-a',
  email: 'account-a@example.com',
  profileDir: '/p',
  profileDirectoryName: 'example-a',
  requireExistingDeviceDefault: false,
  credentialDir: null,
  voiceConsentEnabled: false,
};

const credentialRepository: GoogleCredentialRepository = {
  get: async (): Promise<GoogleCredential> => ({
    email: account.email,
    password: null,
    totpSecret: null,
  }),
};

const baseConfig = (): MeetingSessionConfig => ({
  meetUrl: 'https://meet.google.com/abc-defg-hij',
  account,
  requireExistingDevice: false,
  maxDurationMs: 0,
  admissionTimeoutMs: 1000,
  recording: null,
  chatMessage: null,
});

class ChatNoticeSession implements MeetSessionRepository {
  readonly callOrder: string[] = [];
  readonly postedMessages: string[] = [];

  constructor(
    private readonly admitted: boolean,
    private readonly postResult: 'posted' | 'not-confirmed' = 'posted',
    private readonly postError: Error | null = null,
  ) {}

  launch = async (): Promise<void> => undefined;
  signInIfNeeded = async (): Promise<MeetSignInResult> => 'already-signed-in';
  gotoPreJoin = async (): Promise<void> => undefined;
  disableMicAndCamera = async (): Promise<void> => undefined;
  disableCamera = async (): Promise<void> => undefined;
  detectJoinControls = async (): Promise<MeetControlsState> => ({
    existingDeviceJoinAvailable: false,
    loneJoinAvailable: true,
    plainJoinAvailable: true,
    askToJoinAvailable: false,
    otherParticipantCount: 2,
  });
  joinViaExistingDevice = async (): Promise<void> => undefined;
  joinViaLone = async (): Promise<void> => undefined;
  joinViaAskToJoin = async (): Promise<void> => undefined;
  joinViaPlainButton = async (): Promise<void> => undefined;
  waitForAdmission = async (): Promise<boolean> => {
    this.callOrder.push('admission');
    return this.admitted;
  };
  postChatMessage = async (
    text: string,
  ): Promise<'posted' | 'not-confirmed'> => {
    this.callOrder.push('chat');
    this.postedMessages.push(text);
    if (this.postError !== null) {
      throw this.postError;
    }
    return this.postResult;
  };
  enableJapaneseCaptions = async (): Promise<void> => {
    this.callOrder.push('captions-enabled');
  };
  observeCaptions = async (
    onLine: (line: TranscriptLine) => void,
  ): Promise<void> => {
    this.callOrder.push('captions-observed');
    onLine({ timestamp: 't', speaker: null, text: 'hello' });
  };
  isStillInCall = async (): Promise<boolean> => false;
  countOtherParticipants = async (): Promise<number | null> => null;
  close = async (): Promise<void> => undefined;
}

const build = (
  session: ChatNoticeSession,
  events: string[],
  recorder: MeetingRecorder | null = null,
): MeetingJoinAndTranscribeUseCase => {
  const transcript: TranscriptRepository = {
    writeLine: () => undefined,
    event: (message) => events.push(message),
  };
  return new MeetingJoinAndTranscribeUseCase(
    session,
    credentialRepository,
    transcript,
    new MeetJoinDecideUseCase(),
    recorder,
  );
};

const withChatNotice = (chatMessage: string | null): MeetingSessionConfig =>
  Object.assign(baseConfig(), { chatMessage });

const withRecordingChatNotice = (chatMessage: string): MeetingSessionConfig =>
  Object.assign(withChatNotice(chatMessage), {
    recording: {
      outputFilePath: '/out/meet-recording.mp4',
      aloneStopMs: 60000,
      hardStopAtMs: null,
    },
  });

describe('MeetingJoinAndTranscribeUseCase chat notice', () => {
  it('posts the exact approved notice once after admission and before captions', async () => {
    const session = new ChatNoticeSession(true);
    const events: string[] = [];
    const result = await build(session, events).run({
      config: withChatNotice(approvedChatNotice),
    });
    expect(result.outcome).toBe('transcribing');
    expect(session.postedMessages).toEqual([approvedChatNotice]);
    expect(session.callOrder.indexOf('chat')).toBeGreaterThan(
      session.callOrder.indexOf('admission'),
    );
    expect(session.callOrder.indexOf('chat')).toBeLessThan(
      session.callOrder.indexOf('captions-enabled'),
    );
    expect(events.some((event) => event.includes('Chat notice posted'))).toBe(
      true,
    );
  });

  it('does not post when admission is not granted', async () => {
    const session = new ChatNoticeSession(false);
    const result = await build(session, []).run({
      config: withChatNotice(approvedChatNotice),
    });
    expect(result.outcome).toBe('not-admitted');
    expect(session.postedMessages).toEqual([]);
  });

  it('does not post when chat is not configured', async () => {
    const session = new ChatNoticeSession(true);
    await build(session, []).run({ config: withChatNotice(null) });
    expect(session.postedMessages).toEqual([]);
  });

  it('does not post a second time when the same use case runs again', async () => {
    const session = new ChatNoticeSession(true);
    const useCase = build(session, []);
    const config = withChatNotice(approvedChatNotice);
    await useCase.run({ config });
    await useCase.run({ config });
    expect(session.postedMessages).toEqual([approvedChatNotice]);
  });

  it('reports a posting error without starting recording or captions', async () => {
    const session = new ChatNoticeSession(
      true,
      'posted',
      new Error('chat send failed'),
    );
    const events: string[] = [];
    const recorder = new ChatNoticeRecorder();
    const result = await build(session, events, recorder).run({
      config: withRecordingChatNotice(approvedChatNotice),
    });
    expect(result.outcome).toBe('chat-notice-not-confirmed');
    expect(result.otherParticipantCount).toBe(2);
    expect(recorder.startCount).toBe(0);
    expect(session.callOrder).not.toContain('captions-enabled');
    expect(session.callOrder).not.toContain('captions-observed');
    expect(events.some((event) => event.includes('Chat notice failed'))).toBe(
      true,
    );
    expect(events.some((event) => event.includes('chat send failed'))).toBe(
      true,
    );
  });

  it('reports an unconfirmed post without starting recording or captions', async () => {
    const session = new ChatNoticeSession(true, 'not-confirmed');
    const events: string[] = [];
    const recorder = new ChatNoticeRecorder();
    const result = await build(session, events, recorder).run({
      config: withRecordingChatNotice(approvedChatNotice),
    });
    expect(result.outcome).toBe('chat-notice-not-confirmed');
    expect(result.otherParticipantCount).toBe(2);
    expect(recorder.startCount).toBe(0);
    expect(session.callOrder).not.toContain('captions-enabled');
    expect(session.callOrder).not.toContain('captions-observed');
    expect(
      events.some((event) => event.includes('Chat notice not confirmed')),
    ).toBe(true);
  });

  it('starts recording and captions after the notice is posted', async () => {
    const session = new ChatNoticeSession(true, 'posted');
    const recorder = new ChatNoticeRecorder();
    const result = await build(session, [], recorder).run({
      config: withRecordingChatNotice(approvedChatNotice),
    });
    expect(result.outcome).toBe('transcribing');
    expect(recorder.startCount).toBe(1);
    expect(session.callOrder).toContain('captions-enabled');
    expect(session.callOrder).toContain('captions-observed');
  });

  it('returns the chat notice failure outcome when posting throws', async () => {
    const session = new ChatNoticeSession(
      true,
      'posted',
      new Error('chat send failed'),
    );
    const events: string[] = [];
    const recorder = new ChatNoticeRecorder();
    const result = await build(session, events, recorder).run({
      config: withChatNotice(approvedChatNotice),
    });
    expect(result.outcome).toBe('chat-notice-not-confirmed');
    expect(result.detail).toEqual(expect.any(String));
    expect(recorder.startCount).toBe(0);
    expect(session.callOrder).not.toContain('captions-observed');
    expect(events.some((event) => event.includes('chat send failed'))).toBe(
      true,
    );
  });
});

class ChatNoticeRecorder implements MeetingRecorder {
  startCount = 0;
  stop = async (): Promise<void> => undefined;
  start = async (): Promise<void> => {
    this.startCount += 1;
  };
}
