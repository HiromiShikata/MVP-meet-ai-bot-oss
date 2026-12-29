export interface MeetParticipantDirectory {
  listOtherParticipantNames: () => Promise<string[]>;
  listActiveSpeakerNames: () => Promise<string[]>;
}
