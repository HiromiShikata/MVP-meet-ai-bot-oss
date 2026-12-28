import { mkdtempSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { MeetAccount } from '../../domain/entities/MeetAccount';
import { EnvironmentVariableReader } from '../../domain/usecases/adapter-interfaces/EnvironmentVariableReader';
import { TranscriptRepository } from '../../domain/usecases/adapter-interfaces/TranscriptRepository';
import { FileGoogleCredentialRepository } from './FileGoogleCredentialRepository';

const makeAccount = (credentialDir: string | null): MeetAccount => ({
  key: 'example-a',
  email: 'fallback@example.com',
  profileDir: '/tmp/profile',
  profileDirectoryName: null,
  requireExistingDeviceDefault: true,
  credentialDir,
  voiceConsentEnabled: false,
});

const makeEnvironment = (
  values: Partial<Record<string, string>>,
): EnvironmentVariableReader => ({
  read: (name: string) => values[name] ?? null,
});

const silentTranscript: TranscriptRepository = {
  writeLine: () => undefined,
  event: () => undefined,
};

const makeStore = (files: Record<string, string>): string => {
  const directory = mkdtempSync(join(tmpdir(), 'meet-cred-'));
  for (const [name, value] of Object.entries(files)) {
    writeFileSync(join(directory, name), value);
  }
  return directory;
};

describe('FileGoogleCredentialRepository', () => {
  it('resolves each credential field from the store, environment and account default', async () => {
    const fullStore = makeStore({
      email: 'stored@example.com',
      password: 'stored-password',
      tb: 'STOREDBASE32SECRET',
    });
    const emailOnlyStore = makeStore({ email: 'only@example.com' });
    const emptyStore = makeStore({ email: '', password: '  ', tb: '' });
    const cases = [
      {
        name: 'full store',
        credentialDir: fullStore,
        environment: {},
        expected: {
          email: 'stored@example.com',
          password: 'stored-password',
          totpSecret: 'STOREDBASE32SECRET',
        },
      },
      {
        name: 'email-only store falls back to the account email',
        credentialDir: emailOnlyStore,
        environment: {},
        expected: {
          email: 'only@example.com',
          password: null,
          totpSecret: null,
        },
      },
      {
        name: 'empty files are treated as absent',
        credentialDir: emptyStore,
        environment: {},
        expected: {
          email: 'fallback@example.com',
          password: null,
          totpSecret: null,
        },
      },
      {
        name: 'environment variables take precedence over the store',
        credentialDir: fullStore,
        environment: {
          MEET_GOOGLE_EMAIL: 'env@example.test',
          MEET_GOOGLE_PASSWORD: 'env-password',
          MEET_GOOGLE_TOTP_SECRET: 'ENVBASE32SECRET',
        },
        expected: {
          email: 'env@example.test',
          password: 'env-password',
          totpSecret: 'ENVBASE32SECRET',
        },
      },
      {
        name: 'no credentialDir uses environment values only',
        credentialDir: null,
        environment: { MEET_GOOGLE_PASSWORD: 'env-password' },
        expected: {
          email: 'fallback@example.com',
          password: 'env-password',
          totpSecret: null,
        },
      },
    ];
    for (const testCase of cases) {
      const repository = new FileGoogleCredentialRepository(
        makeEnvironment(testCase.environment),
        silentTranscript,
      );
      expect({
        name: testCase.name,
        credential: await repository.get(makeAccount(testCase.credentialDir)),
      }).toEqual({ name: testCase.name, credential: testCase.expected });
    }
  });
});
