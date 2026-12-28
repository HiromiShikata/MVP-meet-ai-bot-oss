import { existsSync, readFileSync } from 'fs';
import { join } from 'path';
import { GoogleCredential } from '../../domain/entities/GoogleCredential';
import { MeetAccount } from '../../domain/entities/MeetAccount';
import { EnvironmentVariableReader } from '../../domain/usecases/adapter-interfaces/EnvironmentVariableReader';
import { GoogleCredentialRepository } from '../../domain/usecases/adapter-interfaces/GoogleCredentialRepository';
import { TranscriptRepository } from '../../domain/usecases/adapter-interfaces/TranscriptRepository';

// Reads the optional credential files email, password and tb (a base32 TOTP
// secret) from the directory configured for the account. Environment variables
// take precedence over the files; with neither, the persistent profile is used.
export class FileGoogleCredentialRepository implements GoogleCredentialRepository {
  constructor(
    readonly environmentVariableReader: EnvironmentVariableReader,
    readonly transcriptRepository: TranscriptRepository,
  ) {}

  get = async (account: MeetAccount): Promise<GoogleCredential> => {
    const directory = account.credentialDir;
    if (directory === null) {
      this.transcriptRepository.event(
        `Credential resolver for "${account.key}": no credentialDir configured; relying on environment variables or the persistent profile.`,
      );
      return {
        email:
          this.environmentVariableReader.read('MEET_GOOGLE_EMAIL') ??
          account.email,
        password: this.environmentVariableReader.read('MEET_GOOGLE_PASSWORD'),
        totpSecret: this.environmentVariableReader.read(
          'MEET_GOOGLE_TOTP_SECRET',
        ),
      };
    }
    const email =
      this.environmentVariableReader.read('MEET_GOOGLE_EMAIL') ??
      this.readField(directory, 'email') ??
      account.email;
    const password =
      this.environmentVariableReader.read('MEET_GOOGLE_PASSWORD') ??
      this.readField(directory, 'password');
    const totpSecret =
      this.environmentVariableReader.read('MEET_GOOGLE_TOTP_SECRET') ??
      this.readField(directory, 'tb');
    this.transcriptRepository.event(
      `Credential resolver for "${account.key}": email=${email ? 'present' : 'absent'} password=${password ? 'present' : 'absent'} totp=${totpSecret ? 'present' : 'absent'} (values not logged).`,
    );
    return { email, password, totpSecret };
  };

  private readField = (directory: string, name: string): string | null => {
    const file = join(directory, name);
    if (!existsSync(file)) {
      this.transcriptRepository.event(
        `Credential resolver: ${name} file not present in credentialDir; relying on persistent profile.`,
      );
      return null;
    }
    try {
      const value = readFileSync(file, 'utf8').trim();
      if (value === '') {
        this.transcriptRepository.event(
          `Credential resolver: ${name} file is empty; relying on persistent profile.`,
        );
        return null;
      }
      return value;
    } catch (error) {
      this.transcriptRepository.event(
        `Credential resolver: could not read ${name} file (${error instanceof Error ? error.message : String(error)}); relying on persistent profile.`,
      );
      return null;
    }
  };
}
