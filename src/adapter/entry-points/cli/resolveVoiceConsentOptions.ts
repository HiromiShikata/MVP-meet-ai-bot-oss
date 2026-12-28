export type VoiceConsentOptions =
  { enabled: false } | { enabled: true; costLimitUsd: number };

export const resolveVoiceConsentOptions = (input: {
  voiceConsentMode: boolean;
  voiceConsentAllowed: boolean;
  costLimitUsd: string | null;
}): VoiceConsentOptions => {
  if (!input.voiceConsentMode) return { enabled: false };
  if (!input.voiceConsentAllowed) {
    throw new Error(
      'Voice consent mode requires an account with voiceConsentEnabled set to true',
    );
  }
  if (input.costLimitUsd === null || input.costLimitUsd.trim() === '') {
    throw new Error('Voice consent mode requires --voice-cost-limit-usd');
  }
  const costLimitUsd = Number(input.costLimitUsd);
  if (!Number.isFinite(costLimitUsd) || costLimitUsd <= 0) {
    throw new Error(
      'Voice cost limit must be a finite number greater than zero',
    );
  }
  return { enabled: true, costLimitUsd };
};
