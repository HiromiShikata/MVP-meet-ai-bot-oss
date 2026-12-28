import { GoogleCredential } from '../../entities/GoogleCredential';
import { MeetAccount } from '../../entities/MeetAccount';

export interface GoogleCredentialRepository {
  get: (account: MeetAccount) => Promise<GoogleCredential>;
}
