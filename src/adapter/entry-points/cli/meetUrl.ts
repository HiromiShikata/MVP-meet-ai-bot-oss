export const isGoogleMeetUrl = (url: string): boolean =>
  /^https:\/\/meet\.google\.com\//.test(url);
