export type RecordingStopDecision = {
  action: 'continue' | 'stop';
  reason: 'hard-stop-reached' | 'meeting-ended' | 'others-left' | null;
};
