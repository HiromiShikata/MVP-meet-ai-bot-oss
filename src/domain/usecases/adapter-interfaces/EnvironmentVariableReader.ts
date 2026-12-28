export interface EnvironmentVariableReader {
  read: (name: string) => string | null;
}
