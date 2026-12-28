export type VoiceAudioDevices = {
  speakerSinkName: string;
  meetingAudioSourceName: string;
  micSinkName: string;
  micCaptureSourceName: string;
};

export interface VoiceAudioDeviceRepository {
  ensureVirtualDevices: () => Promise<VoiceAudioDevices>;
}
