import { MeetAccount } from '../entities/MeetAccount';

export class MeetAccountSelectUseCase {
  run = async (input: {
    accountKey: string;
    accounts: MeetAccount[];
    requireExistingDeviceOverride?: boolean;
  }): Promise<{ account: MeetAccount; requireExistingDevice: boolean }> => {
    const normalizedKey = input.accountKey.trim().toLowerCase();
    const account = input.accounts.find(
      (candidate) => candidate.key === normalizedKey,
    );
    if (!account) {
      const validKeys = input.accounts
        .map((candidate) => candidate.key)
        .join(', ');
      throw new Error(
        `Unknown account "${input.accountKey}". Valid accounts: ${validKeys}.`,
      );
    }
    const requireExistingDevice =
      input.requireExistingDeviceOverride === undefined
        ? account.requireExistingDeviceDefault
        : input.requireExistingDeviceOverride;
    return { account, requireExistingDevice };
  };
}
