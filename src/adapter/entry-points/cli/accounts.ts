import { readFileSync } from 'fs';
import { MeetAccount } from '../../../domain/entities/MeetAccount';

const requireString = (
  value: unknown,
  field: string,
  index: number,
): string => {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error(
      `Account #${index}: "${field}" must be a non-empty string.`,
    );
  }
  return value;
};

const optionalString = (
  value: unknown,
  field: string,
  index: number,
): string | null => {
  if (value === undefined || value === null) return null;
  return requireString(value, field, index);
};

const requireBoolean = (
  value: unknown,
  field: string,
  index: number,
  defaultValue: boolean,
): boolean => {
  if (value === undefined) return defaultValue;
  if (typeof value !== 'boolean') {
    throw new Error(`Account #${index}: "${field}" must be true or false.`);
  }
  return value;
};

// Parses the account registry JSON: an array of account objects. Each object
// has "key", "email", "profileDir" and optional "profileDirectoryName",
// "requireExistingDeviceDefault" (default false), "credentialDir" (a directory
// holding the files email, password and tb) and "voiceConsentEnabled"
// (default false). The registry holds no secrets; credentials are read from
// environment variables or from credentialDir at run time.
export const parseMeetAccounts = (json: string): MeetAccount[] => {
  const parsed: unknown = JSON.parse(json);
  if (!Array.isArray(parsed)) {
    throw new Error('The account registry must be a JSON array.');
  }
  const keys = new Set<string>();
  return parsed.map((entry: unknown, index: number): MeetAccount => {
    if (typeof entry !== 'object' || entry === null) {
      throw new Error(`Account #${index} must be an object.`);
    }
    const record = entry as Record<string, unknown>;
    const key = requireString(record.key, 'key', index);
    if (keys.has(key)) {
      throw new Error(`Account key "${key}" is defined more than once.`);
    }
    keys.add(key);
    return {
      key,
      email: requireString(record.email, 'email', index),
      profileDir: requireString(record.profileDir, 'profileDir', index),
      profileDirectoryName: optionalString(
        record.profileDirectoryName,
        'profileDirectoryName',
        index,
      ),
      requireExistingDeviceDefault: requireBoolean(
        record.requireExistingDeviceDefault,
        'requireExistingDeviceDefault',
        index,
        false,
      ),
      credentialDir: optionalString(
        record.credentialDir,
        'credentialDir',
        index,
      ),
      voiceConsentEnabled: requireBoolean(
        record.voiceConsentEnabled,
        'voiceConsentEnabled',
        index,
        false,
      ),
    };
  });
};

// Reads the registry from the file named by MEET_ACCOUNTS_FILE. Returns an
// empty list when the variable is absent, so every --account value is then
// rejected as an unknown account.
export const loadMeetAccounts = (
  accountsFilePath: string | null,
): MeetAccount[] => {
  if (accountsFilePath === null || accountsFilePath.trim() === '') return [];
  return parseMeetAccounts(readFileSync(accountsFilePath, 'utf8'));
};
