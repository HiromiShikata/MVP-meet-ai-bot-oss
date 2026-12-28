import { resolveVoiceConsentRunPlan } from './resolveVoiceConsentRunPlan';

describe('resolveVoiceConsentRunPlan', () => {
  it('resolves mode-dependent run plans', () => {
    const cases = [
      {
        name: 'mode off',
        input: { voiceConsentEnabled: false },
        expected: {
          allowRejoin: true,
          forcesRecording: false,
          readsChatMessageOption: true,
          usesVirtualAudioDevices: false,
        },
      },
      {
        name: 'mode on',
        input: { voiceConsentEnabled: true },
        expected: {
          allowRejoin: false,
          forcesRecording: true,
          readsChatMessageOption: false,
          usesVirtualAudioDevices: true,
        },
      },
    ] as const;

    for (const testCase of cases) {
      expect(resolveVoiceConsentRunPlan(testCase.input)).toEqual(
        testCase.expected,
      );
    }
  });

  it('returns exactly the four run plan keys', () => {
    const cases = [
      {
        input: { voiceConsentEnabled: false },
        expected: {
          allowRejoin: true,
          forcesRecording: false,
          readsChatMessageOption: true,
          usesVirtualAudioDevices: false,
        },
      },
      {
        input: { voiceConsentEnabled: true },
        expected: {
          allowRejoin: false,
          forcesRecording: true,
          readsChatMessageOption: false,
          usesVirtualAudioDevices: true,
        },
      },
    ] as const;

    for (const testCase of cases) {
      expect(resolveVoiceConsentRunPlan(testCase.input)).toEqual(
        testCase.expected,
      );
    }
  });
});
