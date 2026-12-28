import * as path from 'path';
import { RecordingConfig } from '../../../domain/entities/RecordingConfig';
import { parseBooleanOptionValue } from './optionValues';

const DEFAULT_ALONE_STOP_MINUTES = '10';

const pickOption = (
  flags: Record<string, string | boolean>,
  flagName: string,
  environmentName: string,
  readEnvironmentVariable: (name: string) => string | null,
): { name: string; value: string | boolean } | null => {
  if (flagName in flags) {
    return { name: `--${flagName}`, value: flags[flagName] };
  }
  const environmentValue = readEnvironmentVariable(environmentName);
  if (environmentValue === null) {
    return null;
  }
  return { name: environmentName, value: environmentValue };
};

const parseAloneStopMs = (
  option: { name: string; value: string | boolean } | null,
): number => {
  const name = option?.name ?? '--record-alone-stop-minutes';
  const value = option?.value ?? DEFAULT_ALONE_STOP_MINUTES;
  if (typeof value !== 'string' || !/^\d+$/.test(value.trim())) {
    throw new Error(`Invalid value for ${name}: ${value}`);
  }
  const minutes = Number(value.trim());
  if (!Number.isSafeInteger(minutes) || minutes < 1) {
    throw new Error(`Invalid value for ${name}: ${value}`);
  }
  return minutes * 60000;
};

const parseHardStopAtMs = (
  option: { name: string; value: string | boolean } | null,
): number | null => {
  if (option === null) {
    return null;
  }
  const { name, value } = option;
  if (
    typeof value !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})$/.test(
      value.trim(),
    )
  ) {
    throw new Error(
      `Invalid value for ${name}: ${value} (ISO 8601 timestamp with an explicit offset or Z is required)`,
    );
  }
  const parsed = Date.parse(value.trim());
  if (Number.isNaN(parsed)) {
    throw new Error(`Invalid value for ${name}: ${value}`);
  }
  return parsed;
};

export const resolveRecordingConfig = (
  flags: Record<string, string | boolean>,
  readEnvironmentVariable: (name: string) => string | null,
  outDir: string,
): RecordingConfig | null => {
  const recordOption = pickOption(
    flags,
    'record',
    'MEET_RECORD',
    readEnvironmentVariable,
  );
  if (
    recordOption === null ||
    !parseBooleanOptionValue(recordOption.name, recordOption.value)
  ) {
    return null;
  }
  return {
    outputFilePath: path.resolve(outDir, 'meet-recording.mp4'),
    aloneStopMs: parseAloneStopMs(
      pickOption(
        flags,
        'record-alone-stop-minutes',
        'MEET_RECORD_ALONE_STOP_MINUTES',
        readEnvironmentVariable,
      ),
    ),
    hardStopAtMs: parseHardStopAtMs(
      pickOption(
        flags,
        'record-hard-stop-at',
        'MEET_RECORD_HARD_STOP_AT',
        readEnvironmentVariable,
      ),
    ),
  };
};
