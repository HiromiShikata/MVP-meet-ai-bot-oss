export type RecordingStopDecision = {
  action: 'continue' | 'stop';
  reason:
    | 'hard-stop-reached'
    | 'meeting-ended'
    | 'others-left'
    | 'closing-finished-and-alone'
    | null;
};
