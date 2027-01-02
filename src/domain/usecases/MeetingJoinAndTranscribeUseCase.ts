import { MeetingSessionConfig } from '../entities/MeetingSessionConfig';
import { GoogleCredentialRepository } from './adapter-interfaces/GoogleCredentialRepository';
import { MeetingRecorder } from './adapter-interfaces/MeetingRecorder';
import { MeetSessionRepository } from './adapter-interfaces/MeetSessionRepository';
import { TranscriptRepository } from './adapter-interfaces/TranscriptRepository';
import { MeetJoinDecideUseCase } from './MeetJoinDecideUseCase';
import { ChatNoticePostDecideUseCase } from './ChatNoticePostDecideUseCase';
import {
  CaptionObservationOutcome,
  RecordingConsentGate,
} from './adapter-interfaces/RecordingConsentGate';

export type MeetJoinAttemptOutcome =
  | 'transcribing'
  | 'challenge-blocked'
  | 'not-signed-in'
  | 'not-joined'
  | 'not-admitted'
  | 'chat-notice-not-confirmed'
  | 'recording-consent-not-granted';

export type MeetJoinAttemptResult = {
  outcome: MeetJoinAttemptOutcome;
  detail: string;
  otherParticipantCount: number | null;
};

export class MeetingJoinAndTranscribeUseCase {
  constructor(
    readonly meetSessionRepository: MeetSessionRepository,
    readonly googleCredentialRepository: GoogleCredentialRepository,
    readonly transcriptRepository: TranscriptRepository,
    readonly meetJoinDecideUseCase: MeetJoinDecideUseCase,
    readonly meetingRecorder: MeetingRecorder | null,
    readonly chatNoticePostDecideUseCase = new ChatNoticePostDecideUseCase(),
    readonly recordingConsentGate: RecordingConsentGate | null = null,
  ) {}
  private chatNoticeAttempted = false;

  private setCaptionLanguageJapanese = async (): Promise<void> => {
    try {
      await this.meetSessionRepository.setCaptionLanguageJapanese?.();
    } catch (error) {
      this.transcriptRepository.event(
        `Caption language setup failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  };

  run = async (input: {
    config: MeetingSessionConfig;
  }): Promise<MeetJoinAttemptResult> => {
    const { config } = input;
    const credential = await this.googleCredentialRepository.get(
      config.account,
    );
    const signInResult =
      await this.meetSessionRepository.signInIfNeeded(credential);
    if (signInResult === 'challenge-blocked') {
      this.transcriptRepository.event(
        'Google sign-in presented an unsolvable challenge; stopping this attempt.',
      );
      return {
        outcome: 'challenge-blocked',
        detail: 'sign-in challenge blocked',
        otherParticipantCount: null,
      };
    }
    if (signInResult === 'not-signed-in') {
      this.transcriptRepository.event(
        'Google account is not signed in; stopping this attempt.',
      );
      return {
        outcome: 'not-signed-in',
        detail: 'Google account is not signed in',
        otherParticipantCount: null,
      };
    }

    await this.meetSessionRepository.gotoPreJoin(config.meetUrl);
    if (this.recordingConsentGate === null) {
      await this.meetSessionRepository.disableMicAndCamera();
    } else {
      await this.meetSessionRepository.disableCamera();
    }
    const controls = await this.meetSessionRepository.detectJoinControls();
    const decision = await this.meetJoinDecideUseCase.run({
      controls,
      requireExistingDevice: config.requireExistingDevice,
      recordingRequested:
        config.recording !== null || this.recordingConsentGate !== null,
    });
    this.transcriptRepository.event(
      `Join controls existingDevice=${controls.existingDeviceJoinAvailable} lone=${controls.loneJoinAvailable} plain=${controls.plainJoinAvailable} otherParticipants=${controls.otherParticipantCount ?? 'unknown'}; requireExistingDevice=${config.requireExistingDevice}; decision=${decision.action} via=${decision.via ?? 'none'} (${decision.reason})`,
    );

    if (decision.action === 'wait') {
      return {
        outcome: 'not-joined',
        detail: decision.reason,
        otherParticipantCount: controls.otherParticipantCount,
      };
    }

    if (decision.via === 'existing-device') {
      await this.meetSessionRepository.joinViaExistingDevice();
    } else if (decision.via === 'plain') {
      await this.meetSessionRepository.joinViaPlainButton();
    } else if (decision.via === 'ask') {
      await this.meetSessionRepository.joinViaAskToJoin();
    } else {
      await this.meetSessionRepository.joinViaLone();
    }

    const admitted = await this.meetSessionRepository.waitForAdmission(
      config.admissionTimeoutMs,
    );
    if (!admitted) {
      return {
        outcome: 'not-admitted',
        detail: 'host admission was not granted within the timeout',
        otherParticipantCount: controls.otherParticipantCount,
      };
    }

    const chatDecision = this.chatNoticePostDecideUseCase.run({
      chatMessage: this.recordingConsentGate
        ? null
        : (config.chatMessage ?? null),
      alreadyAttempted: this.chatNoticeAttempted,
      admitted,
    });
    if (chatDecision.action === 'post' && config.chatMessage !== null) {
      this.chatNoticeAttempted = true;
      try {
        const result = await this.meetSessionRepository.postChatMessage(
          config.chatMessage,
        );
        this.transcriptRepository.event(
          result === 'posted'
            ? 'Chat notice posted.'
            : 'Chat notice not confirmed.',
        );
        if (result !== 'posted') {
          return {
            outcome: 'chat-notice-not-confirmed',
            detail: 'chat notice was not confirmed',
            otherParticipantCount: controls.otherParticipantCount,
          };
        }
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        this.transcriptRepository.event(`Chat notice failed: ${detail}`);
        return {
          outcome: 'chat-notice-not-confirmed',
          detail: `chat notice failed: ${detail}`,
          otherParticipantCount: controls.otherParticipantCount,
        };
      }
    }

    const gate = this.recordingConsentGate;
    let transcribing = false;
    let recordingAllowed = true;
    if (gate !== null) {
      await this.meetSessionRepository.applyRecordingLayout?.();
      let resolveObservation: (
        outcome: CaptionObservationOutcome,
      ) => void = () => undefined;
      const observed = new Promise<CaptionObservationOutcome>((resolve) => {
        resolveObservation = resolve;
      });
      const captionsReady = this.meetSessionRepository
        .enableJapaneseCaptions()
        .then(() =>
          this.meetSessionRepository.observeCaptions((line) => {
            gate.noteCaption(line);
            if (transcribing) this.transcriptRepository.writeLine(line);
          }),
        )
        .then(
          () => {
            this.transcriptRepository.event('Caption observation started.');
            resolveObservation('observing');
            return true;
          },
          (error: unknown) => {
            this.transcriptRepository.event(
              `Caption setup failed: ${error instanceof Error ? error.message : String(error)}`,
            );
            resolveObservation('setup-failed');
            return false;
          },
        )
        .then((observing) => {
          if (observing) return this.setCaptionLanguageJapanese();
        });
      const consent = await gate.requestRecordingConsent({
        observed,
        event: (message) => this.transcriptRepository.event(message),
      });
      if (consent === 'not-granted') {
        return {
          outcome: 'recording-consent-not-granted',
          detail: 'recording consent was not granted',
          otherParticipantCount: controls.otherParticipantCount,
        };
      }
      transcribing = true;
      if (consent === 'transcription-only') recordingAllowed = false;
      await captionsReady;
    }

    if (
      recordingAllowed &&
      config.recording !== null &&
      this.meetingRecorder !== null &&
      gate === null
    ) {
      await this.meetingRecorder.start(config.recording.outputFilePath);
      this.transcriptRepository.event(
        `Recording started: ${config.recording.outputFilePath}`,
      );
    }

    if (gate === null) {
      await this.meetSessionRepository.enableJapaneseCaptions();
      await this.setCaptionLanguageJapanese();
      await this.meetSessionRepository.observeCaptions((line) =>
        this.transcriptRepository.writeLine(line),
      );
    }
    this.transcriptRepository.event(
      'Admitted; Japanese captions enabled and streaming finalized lines.',
    );
    return {
      outcome: 'transcribing',
      detail: 'admitted and observing captions',
      otherParticipantCount: controls.otherParticipantCount,
    };
  };
}
