import { MeetingSessionConfig } from '../entities/MeetingSessionConfig';
import { MeetingRecorder } from './adapter-interfaces/MeetingRecorder';
import { MeetSessionRepository } from './adapter-interfaces/MeetSessionRepository';
import { Sleeper } from './adapter-interfaces/Sleeper';
import { TranscriptRepository } from './adapter-interfaces/TranscriptRepository';
import { MeetingJoinAndTranscribeUseCase } from './MeetingJoinAndTranscribeUseCase';
import { RecordingStopDecideUseCase } from './RecordingStopDecideUseCase';

type RecordingState = {
  lastOtherParticipantSeenAtMs: number | null;
  otherParticipantsGoneSinceMs: number | null;
  stopReached: boolean;
  consecutiveMeetingEndedChecks: number;
  otherParticipantCount: number | null;
};

export const recordingMeetingEndedConsecutiveChecks = 3;

export class MeetingSuperviseUseCase {
  constructor(
    readonly meetSessionRepository: MeetSessionRepository,
    readonly meetingJoinAndTranscribeUseCase: MeetingJoinAndTranscribeUseCase,
    readonly transcriptRepository: TranscriptRepository,
    readonly sleeper: Sleeper,
    readonly now: () => number,
    readonly shouldStop: () => boolean,
    readonly rejoinBackoffMs: number,
    readonly waitForExistingDevicePollMs: number,
    readonly meetingRecorder: MeetingRecorder | null,
    readonly recordingStopDecideUseCase: RecordingStopDecideUseCase,
    readonly allowRejoin = true,
    readonly recordingClosingSpokenAtMs: () => number | null = () => null,
    readonly departureStopMs: number | null = null,
  ) {}

  run = async (input: {
    config: MeetingSessionConfig;
  }): Promise<{ chatNoticeNotConfirmed: boolean }> => {
    let chatNoticeNotConfirmed: boolean;
    try {
      await this.prepareRecorder(input.config);
      chatNoticeNotConfirmed = await this.superviseLoop(input.config);
    } finally {
      try {
        await this.stopRecorder(input.config);
      } finally {
        if (!this.allowRejoin) await this.meetSessionRepository.close();
      }
    }
    return { chatNoticeNotConfirmed };
  };

  private prepareRecorder = async (
    config: MeetingSessionConfig,
  ): Promise<void> => {
    if (
      config.recording === null ||
      this.meetingRecorder === null ||
      this.meetingRecorder.prepare === undefined
    ) {
      return;
    }
    try {
      await this.meetingRecorder.prepare(config.recording.outputFilePath);
      this.transcriptRepository.event('Recording prepared.');
    } catch (error) {
      this.transcriptRepository.event(
        `Recorder prepare failed: ${this.messageOf(error)}`,
      );
    }
  };

  private superviseLoop = async (
    config: MeetingSessionConfig,
  ): Promise<boolean> => {
    const recordingState: RecordingState = {
      lastOtherParticipantSeenAtMs: null,
      otherParticipantsGoneSinceMs: null,
      stopReached: false,
      consecutiveMeetingEndedChecks: 0,
      otherParticipantCount: null,
    };
    const startedAt = this.now();
    const deadline =
      config.maxDurationMs > 0 ? startedAt + config.maxDurationMs : 0;
    const inCallPollMs = this.departureStopMs === null ? 5000 : 500;
    let attempt = 0;
    while (!this.shouldStop()) {
      if (deadline > 0 && this.now() >= deadline) {
        this.transcriptRepository.event(
          'Reached max duration; stopping supervisor.',
        );
        break;
      }
      if (await this.checkRecordingStop(config, recordingState)) {
        break;
      }
      attempt += 1;
      if (attempt > 1) {
        this.transcriptRepository.event(`Rejoin attempt ${attempt}.`);
      }

      let lastOutcome = 'error';
      try {
        await this.meetSessionRepository.launch(
          config.account.profileDir,
          config.account.profileDirectoryName,
        );
        const result = await this.meetingJoinAndTranscribeUseCase.run({
          config,
        });
        lastOutcome = result.outcome;
        if (
          result.otherParticipantCount !== null &&
          result.otherParticipantCount >= 1
        ) {
          recordingState.lastOtherParticipantSeenAtMs = this.now();
          recordingState.otherParticipantsGoneSinceMs = null;
        }
        recordingState.otherParticipantCount = result.otherParticipantCount;
        if (result.outcome === 'transcribing') {
          await this.monitorUntilDrop(
            config,
            deadline,
            inCallPollMs,
            recordingState,
          );
        }
        if (result.outcome === 'chat-notice-not-confirmed') {
          return true;
        }
      } catch (error) {
        this.transcriptRepository.event(
          `Attempt failed: ${this.messageOf(error)}`,
        );
      } finally {
        if (this.allowRejoin) await this.meetSessionRepository.close();
      }

      if (!this.allowRejoin) {
        break;
      }

      if (this.shouldStop() || recordingState.stopReached) {
        break;
      }
      if (recordingState.stopReached) {
        break;
      }
      if (lastOutcome === 'challenge-blocked') {
        this.transcriptRepository.event(
          'Stopping supervisor: sign-in challenge cannot be solved automatically.',
        );
        break;
      }
      if (deadline > 0 && this.now() >= deadline) {
        this.transcriptRepository.event(
          'Reached max duration after attempt; stopping supervisor.',
        );
        break;
      }

      const backoffMs =
        lastOutcome === 'not-joined'
          ? this.waitForExistingDevicePollMs
          : this.rejoinBackoffMs;
      await this.backoff(backoffMs, deadline, config, recordingState);
      if (recordingState.stopReached) {
        break;
      }
    }

    this.transcriptRepository.event(
      `Supervisor stopped after ${attempt} attempt(s).`,
    );
    return false;
  };

  private monitorUntilDrop = async (
    config: MeetingSessionConfig,
    deadline: number,
    inCallPollMs: number,
    recordingState: RecordingState,
  ): Promise<void> => {
    recordingState.consecutiveMeetingEndedChecks = 0;
    let previousReading = recordingState.otherParticipantCount;
    while (!this.shouldStop()) {
      if (deadline > 0 && this.now() >= deadline) {
        return;
      }
      if (await this.checkRecordingStop(config, recordingState)) {
        return;
      }
      const stillInCall = await this.meetSessionRepository.isStillInCall();
      if (config.recording !== null) {
        recordingState.consecutiveMeetingEndedChecks = stillInCall
          ? 0
          : recordingState.consecutiveMeetingEndedChecks + 1;
        if (
          await this.checkRecordingStop(
            config,
            recordingState,
            recordingState.consecutiveMeetingEndedChecks >=
              recordingMeetingEndedConsecutiveChecks
              ? false
              : true,
          )
        ) {
          return;
        }
      } else if (!stillInCall) {
        this.transcriptRepository.event(
          'No longer in the meeting; will re-run the join flow.',
        );
        return;
      }
      if (config.recording !== null) {
        const otherParticipantCount =
          await this.meetSessionRepository.countOtherParticipants();
        recordingState.otherParticipantCount =
          otherParticipantCount ?? previousReading;
        previousReading = otherParticipantCount;
        if (otherParticipantCount !== null && otherParticipantCount >= 1) {
          recordingState.lastOtherParticipantSeenAtMs = this.now();
          recordingState.otherParticipantsGoneSinceMs = null;
        } else if (
          otherParticipantCount === 0 &&
          recordingState.lastOtherParticipantSeenAtMs !== null &&
          recordingState.otherParticipantsGoneSinceMs === null
        ) {
          recordingState.otherParticipantsGoneSinceMs = this.now();
        }
        if (await this.checkRecordingStop(config, recordingState)) {
          return;
        }
      }
      await this.sleeper.sleep(inCallPollMs);
    }
  };

  private backoff = async (
    backoffMs: number,
    deadline: number,
    config: MeetingSessionConfig,
    recordingState: RecordingState,
  ): Promise<void> => {
    let remaining = backoffMs;
    if (deadline > 0) {
      remaining = Math.min(remaining, Math.max(0, deadline - this.now()));
    }
    const backoffEnd = this.now() + remaining;
    while (!this.shouldStop() && this.now() < backoffEnd) {
      if (await this.checkRecordingStop(config, recordingState)) {
        return;
      }
      await this.sleeper.sleep(Math.min(1000, backoffEnd - this.now()));
    }
  };

  private checkRecordingStop = async (
    config: MeetingSessionConfig,
    recordingState: RecordingState,
    stillInCall = true,
  ): Promise<boolean> => {
    if (config.recording === null) {
      return false;
    }
    const decision = await this.recordingStopDecideUseCase.run({
      nowMs: this.now(),
      hardStopAtMs: config.recording.hardStopAtMs,
      aloneStopMs: config.recording.aloneStopMs,
      lastOtherParticipantSeenAtMs: recordingState.lastOtherParticipantSeenAtMs,
      stillInCall,
      closingSpokenAtMs: this.recordingClosingSpokenAtMs(),
      otherParticipantCount: recordingState.otherParticipantCount,
      otherParticipantsGoneSinceMs: recordingState.otherParticipantsGoneSinceMs,
      departureStopMs: this.departureStopMs,
    });
    if (decision.action === 'stop') {
      recordingState.stopReached = true;
      this.transcriptRepository.event(
        `Recording stop condition reached (${decision.reason}); stopping supervisor.`,
      );
      return true;
    }
    return false;
  };

  private stopRecorder = async (
    config: MeetingSessionConfig,
  ): Promise<void> => {
    if (config.recording === null || this.meetingRecorder === null) {
      return;
    }
    try {
      await this.meetingRecorder.stop();
    } catch (error) {
      this.transcriptRepository.event(
        `Recorder stop failed: ${this.messageOf(error)}`,
      );
    }
  };

  private messageOf = (error: unknown): string => {
    if (error instanceof Error) {
      return error.message;
    }
    return String(error);
  };
}
