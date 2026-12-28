export type VoiceConsentRunPlan = {
  allowRejoin: boolean;
  forcesRecording: boolean;
  readsChatMessageOption: boolean;
  usesVirtualAudioDevices: boolean;
};

export const resolveVoiceConsentRunPlan = (input: {
  voiceConsentEnabled: boolean;
}): VoiceConsentRunPlan => ({
  allowRejoin: !input.voiceConsentEnabled,
  forcesRecording: input.voiceConsentEnabled,
  readsChatMessageOption: !input.voiceConsentEnabled,
  usesVirtualAudioDevices: input.voiceConsentEnabled,
});
