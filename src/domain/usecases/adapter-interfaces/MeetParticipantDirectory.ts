export type UnfinalizedCaptionRow = { speaker: string | null; text: string };

export interface MeetParticipantDirectory {
  listOtherParticipantNames: () => Promise<string[]>;
  listActiveSpeakerNames: () => Promise<string[]>;
  readUnfinalizedCaptionRows?: (
    changedSinceMs: number,
  ) => Promise<UnfinalizedCaptionRow[]>;
}
