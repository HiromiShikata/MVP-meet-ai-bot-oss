export type VoiceSpeakerRole = 'bot' | 'participant';

export type VoiceSpeech = {
  speechId: string;
  speakerRole: VoiceSpeakerRole;
  text: string;
  startedAtMs: number;
  completed: boolean;
  instructed?: boolean;
};
