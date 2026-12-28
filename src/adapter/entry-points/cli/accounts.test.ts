import { loadMeetAccounts, parseMeetAccounts } from './accounts';

const validRegistry = JSON.stringify([
  {
    key: 'example-a',
    email: 'account-a@example.com',
    profileDir: '/profiles/example-a',
    requireExistingDeviceDefault: true,
    credentialDir: '/credentials/example-a',
  },
  {
    key: 'example-b',
    email: 'account-b@example.test',
    profileDir: '/profiles/shared',
    profileDirectoryName: 'example-b',
    voiceConsentEnabled: true,
  },
]);

describe('parseMeetAccounts', () => {
  it('parses every account and fills the optional defaults', () => {
    expect(parseMeetAccounts(validRegistry)).toEqual([
      {
        key: 'example-a',
        email: 'account-a@example.com',
        profileDir: '/profiles/example-a',
        profileDirectoryName: null,
        requireExistingDeviceDefault: true,
        credentialDir: '/credentials/example-a',
        voiceConsentEnabled: false,
      },
      {
        key: 'example-b',
        email: 'account-b@example.test',
        profileDir: '/profiles/shared',
        profileDirectoryName: 'example-b',
        requireExistingDeviceDefault: false,
        credentialDir: null,
        voiceConsentEnabled: true,
      },
    ]);
  });

  it('rejects a registry that is not valid', () => {
    const cases = [
      { name: 'not JSON', json: '{' },
      { name: 'not an array', json: '{}' },
      { name: 'entry is not an object', json: '["x"]' },
      {
        name: 'key is missing',
        json: '[{"email":"a@example.com","profileDir":"/p"}]',
      },
      {
        name: 'email is blank',
        json: '[{"key":"a","email":" ","profileDir":"/p"}]',
      },
      {
        name: 'flag is not a boolean',
        json: '[{"key":"a","email":"a@example.com","profileDir":"/p","voiceConsentEnabled":"yes"}]',
      },
      {
        name: 'key is duplicated',
        json: '[{"key":"a","email":"a@example.com","profileDir":"/p"},{"key":"a","email":"b@example.com","profileDir":"/q"}]',
      },
    ];
    const outcomes = cases.map((testCase) => {
      try {
        parseMeetAccounts(testCase.json);
        return { name: testCase.name, threw: false };
      } catch {
        return { name: testCase.name, threw: true };
      }
    });
    expect(outcomes).toEqual(
      cases.map((testCase) => ({ name: testCase.name, threw: true })),
    );
  });
});

describe('loadMeetAccounts', () => {
  it('returns no accounts when the registry file is not configured', () => {
    expect(loadMeetAccounts(null)).toEqual([]);
    expect(loadMeetAccounts('  ')).toEqual([]);
  });

  it('throws when the configured registry file does not exist', () => {
    expect(() =>
      loadMeetAccounts('/nonexistent/meet-accounts-for-test.json'),
    ).toThrow('ENOENT');
  });
});
