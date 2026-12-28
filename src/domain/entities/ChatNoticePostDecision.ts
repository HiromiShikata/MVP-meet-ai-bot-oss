export type ChatNoticePostDecision =
  | { action: 'post'; reason: null }
  | {
      action: 'skip';
      reason: 'not-configured' | 'already-attempted' | 'not-admitted';
    };
