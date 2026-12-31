import { GoogleCredential } from '../../entities/GoogleCredential';
import { MeetControlsState } from '../../entities/MeetControlsState';
import { TranscriptLine } from '../../entities/TranscriptLine';

export type MeetSignInResult =
  'already-signed-in' | 'signed-in' | 'challenge-blocked' | 'not-signed-in';
export type ChatMessagePostResult = 'posted' | 'not-confirmed';

export interface MeetSessionRepository {
  launch: (
    profileDir: string,
    profileDirectoryName: string | null,
  ) => Promise<void>;
  signInIfNeeded: (credential: GoogleCredential) => Promise<MeetSignInResult>;
  gotoPreJoin: (meetUrl: string) => Promise<void>;
  disableMicAndCamera: () => Promise<void>;
  disableCamera: () => Promise<void>;
  applyRecordingLayout?: () => Promise<void>;
  detectJoinControls: () => Promise<MeetControlsState>;
  joinViaExistingDevice: () => Promise<void>;
  joinViaLone: () => Promise<void>;
  joinViaPlainButton: () => Promise<void>;
  joinViaAskToJoin: () => Promise<void>;
  waitForAdmission: (timeoutMs: number) => Promise<boolean>;
  postChatMessage: (text: string) => Promise<ChatMessagePostResult>;
  enableJapaneseCaptions: () => Promise<void>;
  setCaptionLanguageJapanese?: () => Promise<void>;
  observeCaptions: (onLine: (line: TranscriptLine) => void) => Promise<void>;
  isStillInCall: () => Promise<boolean>;
  countOtherParticipants: () => Promise<number | null>;
  close: () => Promise<void>;
}
