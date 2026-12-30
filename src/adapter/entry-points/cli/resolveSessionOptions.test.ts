import { resolveSessionOptions } from './resolveSessionOptions';

type SessionOptionFlags = Record<string, string | boolean>;
type Environment = Record<string, string>;

describe('resolveSessionOptions', () => {
  const resolveWith = (flags: SessionOptionFlags, environment: Environment) =>
    resolveSessionOptions(flags, (name: string) => environment[name] ?? null);

  it('uses defaults when no flags or environment variables are provided', () => {
    expect(resolveWith({}, {})).toEqual({
      requireExistingDeviceOverride: undefined,
      maxDurationMs: 0,
      admissionTimeoutMs: 120000,
      rejoinBackoffMs: 3000,
      waitForExistingDevicePollMs: 20000,
      chromeCdpEndpoint: null,
    });
  });

  it('gives flags precedence over environment variables', () => {
    expect(
      resolveWith(
        {
          'require-existing-device': 'false',
          'max-duration-ms': '1000',
          'admission-timeout-ms': '2000',
        },
        {
          MEET_REQUIRE_EXISTING_DEVICE: 'true',
          MEET_MAX_DURATION_MS: '3000',
          MEET_ADMISSION_TIMEOUT_MS: '4000',
          MEET_REJOIN_BACKOFF_MS: '5000',
          MEET_EXISTING_DEVICE_POLL_MS: '6000',
        },
      ),
    ).toEqual({
      requireExistingDeviceOverride: false,
      maxDurationMs: 1000,
      admissionTimeoutMs: 2000,
      rejoinBackoffMs: 5000,
      waitForExistingDevicePollMs: 6000,
      chromeCdpEndpoint: null,
    });
  });

  const numericCases: Array<{
    flags: SessionOptionFlags;
    environment: Environment;
    expected: Partial<{
      maxDurationMs: number;
      admissionTimeoutMs: number;
      rejoinBackoffMs: number;
      waitForExistingDevicePollMs: number;
    }>;
  }> = [
    {
      flags: { 'max-duration-ms': '42' },
      environment: {},
      expected: { maxDurationMs: 42 },
    },
    {
      flags: {},
      environment: { MEET_MAX_DURATION_MS: '43' },
      expected: { maxDurationMs: 43 },
    },
    {
      flags: { 'admission-timeout-ms': '44' },
      environment: {},
      expected: { admissionTimeoutMs: 44 },
    },
    {
      flags: {},
      environment: { MEET_ADMISSION_TIMEOUT_MS: '45' },
      expected: { admissionTimeoutMs: 45 },
    },
    {
      flags: {},
      environment: { MEET_REJOIN_BACKOFF_MS: '46' },
      expected: { rejoinBackoffMs: 46 },
    },
    {
      flags: {},
      environment: { MEET_EXISTING_DEVICE_POLL_MS: '47' },
      expected: { waitForExistingDevicePollMs: 47 },
    },
  ];

  it.each(numericCases)(
    'accepts valid numeric input',
    ({ flags, environment, expected }) => {
      expect(resolveWith(flags, environment)).toMatchObject(expected);
    },
  );

  const booleanCases: Array<{
    flags: SessionOptionFlags;
    environment: Environment;
    expected: boolean;
  }> = [
    {
      flags: { 'require-existing-device': true },
      environment: {},
      expected: true,
    },
    {
      flags: { 'require-existing-device': 'true' },
      environment: {},
      expected: true,
    },
    {
      flags: { 'require-existing-device': '0' },
      environment: {},
      expected: false,
    },
    {
      flags: {},
      environment: { MEET_REQUIRE_EXISTING_DEVICE: 'yes' },
      expected: true,
    },
    {
      flags: {},
      environment: { MEET_REQUIRE_EXISTING_DEVICE: 'off' },
      expected: false,
    },
  ];

  it.each(booleanCases)(
    'accepts valid boolean input',
    ({ flags, environment, expected }) => {
      expect(resolveWith(flags, environment)).toMatchObject({
        requireExistingDeviceOverride: expected,
      });
    },
  );

  const invalidNumericCases: Array<{
    flags: SessionOptionFlags;
    environment: Environment;
    optionName: string;
  }> = [
    {
      flags: { 'max-duration-ms': true },
      environment: {},
      optionName: '--max-duration-ms',
    },
    {
      flags: { 'max-duration-ms': '1h' },
      environment: {},
      optionName: '--max-duration-ms',
    },
    {
      flags: { 'admission-timeout-ms': '1.5' },
      environment: {},
      optionName: '--admission-timeout-ms',
    },
    {
      flags: {},
      environment: { MEET_MAX_DURATION_MS: '-1' },
      optionName: 'MEET_MAX_DURATION_MS',
    },
    {
      flags: {},
      environment: { MEET_ADMISSION_TIMEOUT_MS: 'NaN' },
      optionName: 'MEET_ADMISSION_TIMEOUT_MS',
    },
    {
      flags: {},
      environment: { MEET_REJOIN_BACKOFF_MS: '1h' },
      optionName: 'MEET_REJOIN_BACKOFF_MS',
    },
    {
      flags: {},
      environment: { MEET_EXISTING_DEVICE_POLL_MS: '1.5' },
      optionName: 'MEET_EXISTING_DEVICE_POLL_MS',
    },
  ];

  it.each(invalidNumericCases)(
    'rejects invalid numeric input',
    ({ flags, environment, optionName }) => {
      expect(() => resolveWith(flags, environment)).toThrow(
        new RegExp(optionName.replaceAll('-', '\\-')),
      );
    },
  );

  const invalidBooleanCases: Array<{
    flags: SessionOptionFlags;
    environment: Environment;
    optionName: string;
  }> = [
    {
      flags: { 'require-existing-device': 'ture' },
      environment: {},
      optionName: '--require-existing-device',
    },
    {
      flags: {},
      environment: { MEET_REQUIRE_EXISTING_DEVICE: 'maybe' },
      optionName: 'MEET_REQUIRE_EXISTING_DEVICE',
    },
  ];

  it.each(invalidBooleanCases)(
    'rejects invalid boolean input',
    ({ flags, environment, optionName }) => {
      expect(() => resolveWith(flags, environment)).toThrow(
        new RegExp(optionName.replaceAll('-', '\\-')),
      );
    },
  );
});

describe('Chrome CDP endpoint', () => {
  it('reads the optional endpoint from the environment', () => {
    expect(
      resolveSessionOptions(
        {},
        (name) =>
          ({ MEET_CHROME_CDP_ENDPOINT: 'http://127.0.0.1:9222' })[name] ?? null,
      ),
    ).toMatchObject({ chromeCdpEndpoint: 'http://127.0.0.1:9222' });
  });
});
