export type JoinDecision = {
  action: 'join' | 'wait';
  via: 'existing-device' | 'lone' | 'plain' | 'ask' | null;
  reason: string;
};
