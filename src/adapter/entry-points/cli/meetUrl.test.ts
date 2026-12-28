import { isGoogleMeetUrl } from './meetUrl';

describe('isGoogleMeetUrl', () => {
  it.each([
    {
      url: 'https://meet.google.com/abc-defg-hij',
      expected: true,
    },
    {
      url: 'http://meet.google.com/abc-defg-hij',
      expected: false,
    },
    {
      url: 'https://example.com/abc-defg-hij',
      expected: false,
    },
    {
      url: 'https://meet.google.com.example.com/abc-defg-hij',
      expected: false,
    },
    {
      url: 'https://evil.example/meet.google.com/abc-defg-hij',
      expected: false,
    },
    {
      url: 'https://www.google.com/abc-defg-hij',
      expected: false,
    },
    {
      url: '',
      expected: false,
    },
  ])('returns $expected for $url', ({ url, expected }) => {
    expect(isGoogleMeetUrl(url)).toBe(expected);
  });
});
