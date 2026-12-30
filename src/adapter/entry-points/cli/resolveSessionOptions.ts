import {
  parseBooleanOptionValue,
  parseNonNegativeIntegerOptionValue,
} from './optionValues';

export type SessionOptions = {
  requireExistingDeviceOverride: boolean | undefined;
  maxDurationMs: number;
  admissionTimeoutMs: number;
  rejoinBackoffMs: number;
  waitForExistingDevicePollMs: number;
  chromeCdpEndpoint: string | null;
};

export const resolveSessionOptions = (
  flags: Record<string, string | boolean>,
  readEnvironmentVariable: (name: string) => string | null,
): SessionOptions => {
  const requireExistingDeviceEnvironment = readEnvironmentVariable(
    'MEET_REQUIRE_EXISTING_DEVICE',
  );
  const requireExistingDeviceOverride =
    'require-existing-device' in flags
      ? parseBooleanOptionValue(
          '--require-existing-device',
          flags['require-existing-device'],
        )
      : requireExistingDeviceEnvironment === null
        ? undefined
        : parseBooleanOptionValue(
            'MEET_REQUIRE_EXISTING_DEVICE',
            requireExistingDeviceEnvironment,
          );
  const maxDurationEnvironment = readEnvironmentVariable(
    'MEET_MAX_DURATION_MS',
  );
  const admissionTimeoutEnvironment = readEnvironmentVariable(
    'MEET_ADMISSION_TIMEOUT_MS',
  );
  const maxDurationFromFlag = 'max-duration-ms' in flags;
  const admissionTimeoutFromFlag = 'admission-timeout-ms' in flags;
  const maxDurationValue = maxDurationFromFlag
    ? flags['max-duration-ms']
    : (maxDurationEnvironment ?? '0');
  const admissionTimeoutValue = admissionTimeoutFromFlag
    ? flags['admission-timeout-ms']
    : (admissionTimeoutEnvironment ?? '120000');

  return {
    requireExistingDeviceOverride,
    maxDurationMs: parseNonNegativeIntegerOptionValue(
      maxDurationFromFlag ? '--max-duration-ms' : 'MEET_MAX_DURATION_MS',
      maxDurationValue,
    ),
    admissionTimeoutMs: parseNonNegativeIntegerOptionValue(
      admissionTimeoutFromFlag
        ? '--admission-timeout-ms'
        : 'MEET_ADMISSION_TIMEOUT_MS',
      admissionTimeoutValue,
    ),
    rejoinBackoffMs: parseNonNegativeIntegerOptionValue(
      'MEET_REJOIN_BACKOFF_MS',
      readEnvironmentVariable('MEET_REJOIN_BACKOFF_MS') ?? '3000',
    ),
    chromeCdpEndpoint: readEnvironmentVariable('MEET_CHROME_CDP_ENDPOINT'),
    waitForExistingDevicePollMs: parseNonNegativeIntegerOptionValue(
      'MEET_EXISTING_DEVICE_POLL_MS',
      readEnvironmentVariable('MEET_EXISTING_DEVICE_POLL_MS') ?? '20000',
    ),
  };
};
