import { MeetAccount } from './MeetAccount';
import { RecordingConfig } from './RecordingConfig';

export type MeetingSessionConfig = {
  meetUrl: string;
  account: MeetAccount;
  requireExistingDevice: boolean;
  maxDurationMs: number;
  admissionTimeoutMs: number;
  recording: RecordingConfig | null;
  chatMessage: string | null;
};
