import { GoogleCredential } from '../entities/GoogleCredential';
import { MeetAccount } from '../entities/MeetAccount';
import { MeetControlsState } from '../entities/MeetControlsState';
import { MeetingSessionConfig } from '../entities/MeetingSessionConfig';
import { RecordingConfig } from '../entities/RecordingConfig';
import { TranscriptLine } from '../entities/TranscriptLine';
import { GoogleCredentialRepository } from './adapter-interfaces/GoogleCredentialRepository';
import { MeetingRecorder } from './adapter-interfaces/MeetingRecorder';
import {
  MeetSessionRepository,
  MeetSignInResult,
} from './adapter-interfaces/MeetSessionRepository';
import { TranscriptRepository } from './adapter-interfaces/TranscriptRepository';
import { MeetingJoinAndTranscribeUseCase } from './MeetingJoinAndTranscribeUseCase';
import { MeetJoinDecideUseCase } from './MeetJoinDecideUseCase';
import { RecordingConsentGate } from './adapter-interfaces/RecordingConsentGate';

class FakeMeetSessionRepository implements MeetSessionRepository {
  joinViaExistingDeviceCount = 0;
  joinViaLoneCount = 0;
  joinViaPlainButtonCount = 0;
  joinViaAskToJoinCount = 0;
  gotoPreJoinCount = 0;
  callOrder: string[] = [];
  disableMicAndCameraCount = 0;
  disableCameraCount = 0;

  constructor(
    private readonly controls: MeetControlsState,
    private readonly signInResult: MeetSignInResult = 'already-signed-in',
    private readonly admitted = true,
  ) {}

  launch = async (): Promise<void> => undefined;
  countOtherParticipants = async (): Promise<number | null> => null;
  signInIfNeeded = async (): Promise<MeetSignInResult> => this.signInResult;
  gotoPreJoin = async (): Promise<void> => {
    this.gotoPreJoinCount += 1;
  };
  disableMicAndCamera = async (): Promise<void> => {
    this.disableMicAndCameraCount += 1;
  };
  disableCamera = async (): Promise<void> => {
    this.disableCameraCount += 1;
  };
  applyRecordingLayout = async (): Promise<void> => {
    this.callOrder.push('recording-layout');
  };
  detectJoinControls = async (): Promise<MeetControlsState> => this.controls;
  joinViaExistingDevice = async (): Promise<void> => {
    this.joinViaExistingDeviceCount += 1;
  };
  joinViaLone = async (): Promise<void> => {
    this.joinViaLoneCount += 1;
  };
  joinViaPlainButton = async (): Promise<void> => {
    this.joinViaPlainButtonCount += 1;
  };
  joinViaAskToJoin = async (): Promise<void> => {
    this.joinViaAskToJoinCount += 1;
  };
  waitForAdmission = async (): Promise<boolean> => this.admitted;
  postChatMessage = async (): Promise<'posted' | 'not-confirmed'> => 'posted';
  enableJapaneseCaptions = async (): Promise<void> => {
    this.callOrder.push('captions');
  };
  observeCaptions = async (
    onLine: (line: TranscriptLine) => void,
  ): Promise<void> => {
    onLine({ timestamp: 't', speaker: null, text: 'hello' });
  };
  isStillInCall = async (): Promise<boolean> => false;
  close = async (): Promise<void> => undefined;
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

describe('MeetingJoinAndTranscribeUseCase', () => {
  it('stops with not-signed-in before navigating to the pre-join page', async () => {
    const session = new FakeMeetSessionRepository(
      {
        existingDeviceJoinAvailable: false,
        loneJoinAvailable: false,
        plainJoinAvailable: false,
        askToJoinAvailable: false,
        otherParticipantCount: null,
      },
      'not-signed-in' as MeetSignInResult,
    );
    const events: string[] = [];
    const transcript = {
      writeLine: () => undefined,
      event: (message: string) => events.push(message),
    };
    const result = await new MeetingJoinAndTranscribeUseCase(
      session,
      credentialRepository,
      transcript,
      new MeetJoinDecideUseCase(),
      null,
    ).run({ config: configWith(true) });

    expect(String(result.outcome)).toBe('not-signed-in');
    expect(session.gotoPreJoinCount).toBe(0);
    expect(events.join('\n')).toContain('not signed in');
  });
  it('speaks the greeting and consent question before a caption setup that never resolves', async () => {
    const session = new FakeMeetSessionRepository({
      existingDeviceJoinAvailable: false,
      loneJoinAvailable: false,
      plainJoinAvailable: true,
      askToJoinAvailable: false,
      otherParticipantCount: 2,
    });
    session.enableJapaneseCaptions = async () =>
      new Promise<void>(() => undefined);
    const spoken: string[] = [];
    const gate: RecordingConsentGate = {
      requestRecordingConsent: jest.fn(async () => {
        spoken.push(
          'こんにちは。',
          '議事録の作成のために録画と文字起こしを行って良いでしょうか？',
        );
        return 'not-granted' as const;
      }),
      noteCaption: jest.fn(),
    };
    const run = new MeetingJoinAndTranscribeUseCase(
      session,
      credentialRepository,
      silentTranscript,
      new MeetJoinDecideUseCase(),
      null,
      undefined,
      gate,
    ).run({
      config: {
        ...configWith(false),
        recording: {
          outputFilePath: '/out/a.mp4',
          aloneStopMs: 1000,
          hardStopAtMs: null,
        },
      },
    });

    await expect(
      Promise.race([
        run,
        new Promise<never>((_, reject) =>
          setTimeout(
            () => reject(new Error('caption setup delayed consent')),
            50,
          ),
        ),
      ]),
    ).resolves.toEqual(
      expect.objectContaining({ outcome: 'recording-consent-not-granted' }),
    );
    expect(spoken).toEqual([
      'こんにちは。',
      '議事録の作成のために録画と文字起こしを行って良いでしょうか？',
    ]);
  });

  it('pins the existing no-gate camera and microphone shutdown behavior', async () => {
    const session = new FakeMeetSessionRepository({
      existingDeviceJoinAvailable: false,
      loneJoinAvailable: true,
      plainJoinAvailable: false,
      askToJoinAvailable: false,
      otherParticipantCount: null,
    });
    const useCase = new MeetingJoinAndTranscribeUseCase(
      session,
      credentialRepository,
      silentTranscript,
      new MeetJoinDecideUseCase(),
      null,
    );
    await useCase.run({ config: configWith(true) });
    expect(session.disableMicAndCameraCount).toBe(1);
    expect(session.disableCameraCount).toBe(0);
  });

  it('uses the consent gate after admission and before recording or captions', async () => {
    const session = new FakeMeetSessionRepository({
      existingDeviceJoinAvailable: false,
      loneJoinAvailable: false,
      plainJoinAvailable: true,
      askToJoinAvailable: false,
      otherParticipantCount: 2,
    });
    const recorder = {
      start: jest.fn(async () => undefined),
      stop: jest.fn(async () => undefined),
    };
    const gate: RecordingConsentGate = {
      requestRecordingConsent: jest.fn(async () => 'granted'),
      noteCaption: jest.fn(),
    };
    const useCase = new MeetingJoinAndTranscribeUseCase(
      session,
      credentialRepository,
      silentTranscript,
      new MeetJoinDecideUseCase(),
      recorder,
      undefined,
      gate,
    );
    const result = await useCase.run({
      config: {
        ...configWith(false),
        recording: {
          outputFilePath: '/out/a.mp4',
          aloneStopMs: 1000,
          hardStopAtMs: null,
        },
      },
    });
    expect(result.outcome).toBe('transcribing');
    expect(session.disableCameraCount).toBe(1);
    expect(session.disableMicAndCameraCount).toBe(0);
    expect(gate.requestRecordingConsent).toHaveBeenCalledTimes(1);
    expect(recorder.start).not.toHaveBeenCalled();
  });

  it('applies the recording layout before requesting consent in the voice-consent path', async () => {
    const session = new FakeMeetSessionRepository({
      existingDeviceJoinAvailable: false,
      loneJoinAvailable: false,
      plainJoinAvailable: true,
      askToJoinAvailable: false,
      otherParticipantCount: 2,
    });
    const order: string[] = session.callOrder;
    const gate: RecordingConsentGate = {
      requestRecordingConsent: jest.fn(async () => {
        order.push('consent');
        return 'not-granted' as const;
      }),
      noteCaption: jest.fn(),
    };
    const useCase = new MeetingJoinAndTranscribeUseCase(
      session,
      credentialRepository,
      silentTranscript,
      new MeetJoinDecideUseCase(),
      null,
      undefined,
      gate,
    );

    await useCase.run({ config: configWith(false) });

    expect(order.indexOf('recording-layout')).toBeLessThan(
      order.indexOf('consent'),
    );
  });

  it('does not record or transcribe when consent is not granted', async () => {
    const writtenLines: TranscriptLine[] = [];
    const session = new FakeMeetSessionRepository({
      existingDeviceJoinAvailable: false,
      loneJoinAvailable: false,
      plainJoinAvailable: true,
      askToJoinAvailable: false,
      otherParticipantCount: 2,
    });
    const recorder = {
      start: jest.fn(async () => undefined),
      stop: jest.fn(async () => undefined),
    };
    const gate: RecordingConsentGate = {
      requestRecordingConsent: jest.fn(async () => 'not-granted'),
      noteCaption: jest.fn(),
    };
    const useCase = new MeetingJoinAndTranscribeUseCase(
      session,
      credentialRepository,
      { ...silentTranscript, writeLine: (line) => writtenLines.push(line) },
      new MeetJoinDecideUseCase(),
      recorder,
      undefined,
      gate,
    );
    const result = await useCase.run({
      config: {
        ...configWith(false),
        recording: {
          outputFilePath: '/out/a.mp4',
          aloneStopMs: 1000,
          hardStopAtMs: null,
        },
      },
    });
    expect(result.outcome).toBe('recording-consent-not-granted');
    expect(recorder.start).not.toHaveBeenCalled();
    expect(session.callOrder).toEqual(['recording-layout', 'captions']);
    expect(writtenLines).toEqual([]);
  });
  it('writes the caption lines observed before consent only after consent is granted', async () => {
    const writtenLines: TranscriptLine[] = [];
    const session = new FakeMeetSessionRepository({
      existingDeviceJoinAvailable: false,
      loneJoinAvailable: false,
      plainJoinAvailable: true,
      askToJoinAvailable: false,
      otherParticipantCount: 2,
    });
    let emitCaption = null as ((line: TranscriptLine) => void) | null;
    session.observeCaptions = async (onLine) => {
      emitCaption = onLine;
      onLine({ timestamp: 'before', speaker: 'Guest Taro', text: 'はい' });
    };
    const observedBeforeConsent: TranscriptLine[] = [];
    const gate: RecordingConsentGate = {
      requestRecordingConsent: jest.fn(async () => {
        expect(writtenLines).toEqual([]);
        return 'granted' as const;
      }),
      noteCaption: jest.fn((line: TranscriptLine) => {
        observedBeforeConsent.push(line);
      }),
    };
    const useCase = new MeetingJoinAndTranscribeUseCase(
      session,
      credentialRepository,
      { ...silentTranscript, writeLine: (line) => writtenLines.push(line) },
      new MeetJoinDecideUseCase(),
      null,
      undefined,
      gate,
    );
    const result = await useCase.run({
      config: {
        ...configWith(false),
        recording: {
          outputFilePath: '/out/a.mp4',
          aloneStopMs: 1000,
          hardStopAtMs: null,
        },
      },
    });
    expect(result.outcome).toBe('transcribing');
    expect(observedBeforeConsent).toEqual([
      { timestamp: 'before', speaker: 'Guest Taro', text: 'はい' },
    ]);
    expect(writtenLines).toEqual([]);
    emitCaption?.({
      timestamp: 'after',
      speaker: 'Guest Taro',
      text: '議題です',
    });
    expect(writtenLines).toEqual([
      { timestamp: 'after', speaker: 'Guest Taro', text: '議題です' },
    ]);
  });
  it('transcribes without recording when only transcription consent is granted', async () => {
    const session = new FakeMeetSessionRepository({
      existingDeviceJoinAvailable: false,
      loneJoinAvailable: false,
      plainJoinAvailable: true,
      askToJoinAvailable: false,
      otherParticipantCount: 2,
    });
    const recorder = {
      start: jest.fn(async () => undefined),
      stop: jest.fn(async () => undefined),
    };
    const gate: RecordingConsentGate = {
      requestRecordingConsent: jest.fn(
        async () => 'transcription-only' as const,
      ),
      noteCaption: jest.fn(),
    };
    const useCase = new MeetingJoinAndTranscribeUseCase(
      session,
      credentialRepository,
      silentTranscript,
      new MeetJoinDecideUseCase(),
      recorder,
      undefined,
      gate,
    );
    const result = await useCase.run({
      config: {
        ...configWith(false),
        recording: {
          outputFilePath: '/out/a.mp4',
          aloneStopMs: 1000,
          hardStopAtMs: null,
        },
      },
    });
    expect(result.outcome).toBe('transcribing');
    expect(recorder.start).not.toHaveBeenCalled();
  });
  it('does not click any join control when require-existing-device is set and only lone join is available', async () => {
    const session = new FakeMeetSessionRepository({
      existingDeviceJoinAvailable: false,
      loneJoinAvailable: true,
      plainJoinAvailable: false,
      askToJoinAvailable: false,
      otherParticipantCount: null,
    });
    const useCase = new MeetingJoinAndTranscribeUseCase(
      session,
      credentialRepository,
      silentTranscript,
      new MeetJoinDecideUseCase(),
      null,
    );
    const result = await useCase.run({ config: configWith(true) });
    expect(result.outcome).toBe('not-joined');
    expect(session.joinViaLoneCount).toBe(0);
    expect(session.joinViaExistingDeviceCount).toBe(0);
  });

  it('joins via the existing device and transcribes when the account is present elsewhere', async () => {
    const session = new FakeMeetSessionRepository({
      existingDeviceJoinAvailable: true,
      loneJoinAvailable: false,
      plainJoinAvailable: false,
      askToJoinAvailable: false,
      otherParticipantCount: null,
    });
    const lines: TranscriptLine[] = [];
    const transcript: TranscriptRepository = {
      writeLine: (line) => lines.push(line),
      event: () => undefined,
    };
    const useCase = new MeetingJoinAndTranscribeUseCase(
      session,
      credentialRepository,
      transcript,
      new MeetJoinDecideUseCase(),
      null,
    );
    const result = await useCase.run({ config: configWith(true) });
    expect(result.outcome).toBe('transcribing');
    expect(session.joinViaExistingDeviceCount).toBe(1);
    expect(lines).toHaveLength(1);
  });

  it('stops the attempt when sign-in is challenge-blocked', async () => {
    const session = new FakeMeetSessionRepository(
      {
        existingDeviceJoinAvailable: true,
        loneJoinAvailable: false,
        plainJoinAvailable: false,
        askToJoinAvailable: false,
        otherParticipantCount: null,
      },
      'challenge-blocked',
    );
    const useCase = new MeetingJoinAndTranscribeUseCase(
      session,
      credentialRepository,
      silentTranscript,
      new MeetJoinDecideUseCase(),
      null,
    );
    const result = await useCase.run({ config: configWith(true) });
    expect(result.outcome).toBe('challenge-blocked');
    expect(session.joinViaExistingDeviceCount).toBe(0);
  });

  it('reports not-admitted when host admission is not granted', async () => {
    const session = new FakeMeetSessionRepository(
      {
        existingDeviceJoinAvailable: true,
        loneJoinAvailable: false,
        plainJoinAvailable: false,
        askToJoinAvailable: false,
        otherParticipantCount: null,
      },
      'already-signed-in',
      false,
    );
    const useCase = new MeetingJoinAndTranscribeUseCase(
      session,
      credentialRepository,
      silentTranscript,
      new MeetJoinDecideUseCase(),
      null,
    );
    const result = await useCase.run({ config: configWith(true) });
    expect(result.outcome).toBe('not-admitted');
  });

  describe('recording', () => {
    const recordingConfig: RecordingConfig = {
      outputFilePath: '/out/meet-recording.mp4',
      aloneStopMs: 600000,
      hardStopAtMs: null,
    };
    const recordingSessionConfig = (): MeetingSessionConfig => ({
      ...configWith(true),
      recording: recordingConfig,
    });
    const plainWithOthers: MeetControlsState = {
      existingDeviceJoinAvailable: false,
      loneJoinAvailable: false,
      plainJoinAvailable: true,
      askToJoinAvailable: false,
      otherParticipantCount: 2,
    };

    class FakeMeetingRecorder implements MeetingRecorder {
      startedPaths: string[] = [];
      stopCount = 0;
      constructor(private readonly order: string[] | null = null) {}
      start = async (outputFilePath: string): Promise<void> => {
        this.startedPaths.push(outputFilePath);
        this.order?.push('recorder-start');
      };
      stop = async (): Promise<void> => {
        this.stopCount += 1;
      };
    }

    const build = (
      session: FakeMeetSessionRepository,
      recorder: MeetingRecorder | null,
      transcript: TranscriptRepository = silentTranscript,
    ): MeetingJoinAndTranscribeUseCase =>
      new MeetingJoinAndTranscribeUseCase(
        session,
        credentialRepository,
        transcript,
        new MeetJoinDecideUseCase(),
        recorder,
      );

    it('joins via the plain button only and starts the recorder with the configured path after admission', async () => {
      const session = new FakeMeetSessionRepository(plainWithOthers);
      const recorder = new FakeMeetingRecorder(session.callOrder);
      const result = await build(session, recorder).run({
        config: recordingSessionConfig(),
      });
      expect(result.outcome).toBe('transcribing');
      expect(result.otherParticipantCount).toBe(2);
      expect(session.joinViaPlainButtonCount).toBe(1);
      expect(session.joinViaLoneCount).toBe(0);
      expect(session.joinViaExistingDeviceCount).toBe(0);
      expect(recorder.startedPaths).toEqual(['/out/meet-recording.mp4']);
      expect(session.callOrder).toEqual(['recorder-start', 'captions']);
    });

    it('logs a transcript event when the recorder starts', async () => {
      const session = new FakeMeetSessionRepository(plainWithOthers);
      const events: string[] = [];
      const transcript: TranscriptRepository = {
        writeLine: () => undefined,
        event: (message) => events.push(message),
      };
      await build(session, new FakeMeetingRecorder(), transcript).run({
        config: recordingSessionConfig(),
      });
      expect(events.length).toBeGreaterThan(0);
      expect(events.some((event) => /record/i.test(event))).toBe(true);
    });

    const askToJoinOnly: MeetControlsState = {
      existingDeviceJoinAvailable: false,
      loneJoinAvailable: false,
      plainJoinAvailable: false,
      askToJoinAvailable: true,
      otherParticipantCount: null,
    };

    it('requests to join when only ask-to-join is offered and does not enter or record when the host does not admit', async () => {
      const session = new FakeMeetSessionRepository(
        askToJoinOnly,
        'already-signed-in',
        false,
      );
      const recorder = new FakeMeetingRecorder();
      const result = await build(session, recorder).run({
        config: { ...configWith(false), recording: recordingConfig },
      });
      expect(result.outcome).toBe('not-admitted');
      expect(session.joinViaAskToJoinCount).toBe(1);
      expect(session.joinViaPlainButtonCount).toBe(0);
      expect(session.joinViaLoneCount).toBe(0);
      expect(recorder.startedPaths).toEqual([]);
    });

    it('requests to join when only ask-to-join is offered and records once the host admits', async () => {
      const session = new FakeMeetSessionRepository(
        askToJoinOnly,
        'already-signed-in',
        true,
      );
      const recorder = new FakeMeetingRecorder();
      const result = await build(session, recorder).run({
        config: { ...configWith(false), recording: recordingConfig },
      });
      expect(result.outcome).toBe('transcribing');
      expect(session.joinViaAskToJoinCount).toBe(1);
      expect(recorder.startedPaths).toEqual(['/out/meet-recording.mp4']);
    });

    it.each<[string, MeetControlsState]>([
      [
        'only existing-device and lone controls are present',
        {
          existingDeviceJoinAvailable: true,
          loneJoinAvailable: true,
          plainJoinAvailable: false,
          askToJoinAvailable: false,
          otherParticipantCount: 3,
        },
      ],
      [
        'only the lone control is present',
        {
          existingDeviceJoinAvailable: false,
          loneJoinAvailable: true,
          plainJoinAvailable: false,
          askToJoinAvailable: false,
          otherParticipantCount: 3,
        },
      ],
      [
        'the plain button is present but nobody else is in the call',
        { ...plainWithOthers, otherParticipantCount: 0 },
      ],
      [
        'the plain button is present but the count is unknown',
        { ...plainWithOthers, otherParticipantCount: null },
      ],
    ])(
      'does not click any join control nor start the recorder when %s',
      async (_name, controls) => {
        const session = new FakeMeetSessionRepository(controls);
        const recorder = new FakeMeetingRecorder();
        const result = await build(session, recorder).run({
          config: recordingSessionConfig(),
        });
        expect(result.outcome).toBe('not-joined');
        expect(result.otherParticipantCount).toBe(
          controls.otherParticipantCount,
        );
        expect(session.joinViaPlainButtonCount).toBe(0);
        expect(session.joinViaLoneCount).toBe(0);
        expect(session.joinViaExistingDeviceCount).toBe(0);
        expect(recorder.startedPaths).toEqual([]);
      },
    );

    it('does not start the recorder when the host does not admit the bot', async () => {
      const session = new FakeMeetSessionRepository(
        plainWithOthers,
        'already-signed-in',
        false,
      );
      const recorder = new FakeMeetingRecorder();
      const result = await build(session, recorder).run({
        config: { ...configWith(false), recording: recordingConfig },
      });
      expect(result.outcome).toBe('not-admitted');
      expect(session.joinViaPlainButtonCount).toBe(1);
      expect(recorder.startedPaths).toEqual([]);
    });

    it('reports a null participant count when sign-in is challenge-blocked', async () => {
      const session = new FakeMeetSessionRepository(
        plainWithOthers,
        'challenge-blocked',
      );
      const recorder = new FakeMeetingRecorder();
      const result = await build(session, recorder).run({
        config: recordingSessionConfig(),
      });
      expect(result.outcome).toBe('challenge-blocked');
      expect(result.otherParticipantCount).toBeNull();
      expect(recorder.startedPaths).toEqual([]);
    });

    it('transcribes without a recorder when a recorder is not supplied', async () => {
      const session = new FakeMeetSessionRepository(plainWithOthers);
      const result = await build(session, null).run({
        config: recordingSessionConfig(),
      });
      expect(result.outcome).toBe('transcribing');
      expect(session.joinViaPlainButtonCount).toBe(1);
    });

    it('does not start the recorder when the config has no recording', async () => {
      const session = new FakeMeetSessionRepository({
        existingDeviceJoinAvailable: true,
        loneJoinAvailable: false,
        plainJoinAvailable: true,
        askToJoinAvailable: false,
        otherParticipantCount: 2,
      });
      const recorder = new FakeMeetingRecorder();
      const result = await build(session, recorder).run({
        config: configWith(true),
      });
      expect(result.outcome).toBe('transcribing');
      expect(session.joinViaExistingDeviceCount).toBe(1);
      expect(session.joinViaPlainButtonCount).toBe(0);
      expect(recorder.startedPaths).toEqual([]);
    });
  });
});
