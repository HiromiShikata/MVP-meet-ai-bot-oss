export type FacilitatorAgendaItem = {
  title: string;
  handOffText: string;
};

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
  externalGuestCount?: number;
  internalGuestNamesComplete?: boolean;
  botImagePath?: string;
};
