import { MeetAccount } from '../entities/MeetAccount';
import { MeetAccountSelectUseCase } from './MeetAccountSelectUseCase';

const makeAccount = (
  key: string,
  requireExistingDeviceDefault: boolean,
): MeetAccount => ({
  key,
  email: `${key}@example.com`,
  profileDir: `/profiles/${key}`,
  profileDirectoryName: null,
  requireExistingDeviceDefault,
  credentialDir: null,
  voiceConsentEnabled: false,
});

const accounts: MeetAccount[] = [
  makeAccount('example-a', true),
  makeAccount('example-b', false),
];

describe('MeetAccountSelectUseCase', () => {
  const useCase = new MeetAccountSelectUseCase();

  it('selects the account by key and applies its require-existing-device default', async () => {
    const cases = [
      {
        name: 'default true from the account',
        accountKey: 'example-a',
        override: undefined,
        expected: { key: 'example-a', requireExistingDevice: true },
      },
      {
        name: 'default false from the account',
        accountKey: 'example-b',
        override: undefined,
        expected: { key: 'example-b', requireExistingDevice: false },
      },
      {
        name: 'override wins over the account default',
        accountKey: 'example-a',
        override: false,
        expected: { key: 'example-a', requireExistingDevice: false },
      },
      {
        name: 'key is trimmed and lower-cased',
        accountKey: '  Example-B ',
        override: undefined,
        expected: { key: 'example-b', requireExistingDevice: false },
      },
    ];
    for (const testCase of cases) {
      const result = await useCase.run({
        accountKey: testCase.accountKey,
        accounts,
        requireExistingDeviceOverride: testCase.override,
      });
      expect({
        name: testCase.name,
        key: result.account.key,
        requireExistingDevice: result.requireExistingDevice,
      }).toEqual({ name: testCase.name, ...testCase.expected });
    }
  });

  it('rejects an unknown key and lists the valid keys', async () => {
    await expect(
      useCase.run({ accountKey: 'unknown', accounts }),
    ).rejects.toThrow('Valid accounts: example-a, example-b.');
  });
});
