export interface GptLiveAudioTransport {
  createSdpOffer: () => Promise<string>;
  applySdpAnswer: (sdpAnswer: string) => Promise<void>;
  sendEvent: (event: Record<string, unknown>) => void;
  setOutputMuted: (muted: boolean) => void;
  onEvent: (handler: (event: Record<string, unknown>) => void) => void;
  billedSeconds: () => number;
  close: () => Promise<void>;
}
