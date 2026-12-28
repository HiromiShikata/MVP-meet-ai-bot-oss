export type MeetAccount = {
  key: string;
  email: string;
  profileDir: string;
  profileDirectoryName: string | null;
  requireExistingDeviceDefault: boolean;
  credentialDir: string | null;
  voiceConsentEnabled: boolean;
};
