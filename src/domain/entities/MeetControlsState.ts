export type MeetControlsState = {
  existingDeviceJoinAvailable: boolean;
  loneJoinAvailable: boolean;
  plainJoinAvailable: boolean;
  askToJoinAvailable: boolean;
  otherParticipantCount: number | null;
};
