import { FacilitatorVoiceSetting } from './FacilitatorVoice';

export type FacilitatorAgendaItem = {
  title: string;
  handOffText: string;
};

export type FacilitatorLineSceneKey =
  | 'selfIntroduction'
  | 'consentBoth'
  | 'consentTranscriptOnly'
  | 'grantedBoth'
  | 'grantedTranscriptOnly'
  | 'refusedBoth'
  | 'notHeard'
  | 'stopRequested'
  | 'askedIfRobot'
  | 'joinedLate'
  | 'agendaConfirmation'
  | 'timeRemaining'
  | 'wrapUp'
  | 'closing';

export type FacilitatorConfig = {
  facilitatorName: string;
  companyName: string;
  meetingStartAtMs: number;
  meetingEndAtMs: number;
  greetingText: string;
  closingText: string;
  agenda: FacilitatorAgendaItem[];
  timeAnnouncementMinutesBeforeEnd: number[];
  botSpeakerName: string;
  internalSpeakerNames: string[];
  externalSpeakerNames: string[];
  botImagePath?: string;
  voice?: FacilitatorVoiceSetting;
  voiceDescription?: string;
  spokenLines?: Partial<Record<FacilitatorLineSceneKey, string>>;
};
