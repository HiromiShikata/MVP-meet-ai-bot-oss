export interface TotpGenerator {
  generate: (base32Secret: string) => string;
}
