import {
  computeBilledSeconds,
  resolveGptLiveBrowserLaunchOptions,
} from './ChromiumGptLiveAudioTransport';

describe('computeBilledSeconds', () => {
  it.each([
    { connectedAtMs: null, nowMs: 1000, reportedSeconds: null, expected: 0 },
    { connectedAtMs: 1000, nowMs: 1000, reportedSeconds: null, expected: 15 },
    { connectedAtMs: 1000, nowMs: 1621, reportedSeconds: null, expected: 15 },
    { connectedAtMs: 1000, nowMs: 1621, reportedSeconds: 22, expected: 22 },
    { connectedAtMs: 1000, nowMs: 21234, reportedSeconds: 0, expected: 21 },
  ])(
    'charges the WebRTC creation minimum and reported usage correctly',
    (testCase) => {
      expect(computeBilledSeconds(testCase)).toBe(testCase.expected);
    },
  );
});

describe('resolveGptLiveBrowserLaunchOptions', () => {
  it('keeps headless Chrome audio enabled for the output sink', () => {
    const environment = { AUDIO_SINK: 'meet_mic' };

    expect(resolveGptLiveBrowserLaunchOptions(environment)).toEqual({
      channel: 'chrome',
      headless: true,
      args: ['--autoplay-policy=no-user-gesture-required'],
      ignoreDefaultArgs: ['--mute-audio'],
      env: environment,
    });
  });
});
