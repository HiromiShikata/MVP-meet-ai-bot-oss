import { createHmac } from 'crypto';
import { TotpGenerator } from '../../domain/usecases/adapter-interfaces/TotpGenerator';

export class NodeTotpGenerator implements TotpGenerator {
  generate = (
    base32Secret: string,
    timeStepSeconds = 30,
    digits = 6,
    nowMs: number = Date.now(),
  ): string => {
    const key = this.base32Decode(base32Secret);
    const counter = Math.floor(nowMs / 1000 / timeStepSeconds);
    const counterBytes = Buffer.alloc(8);
    counterBytes.writeBigUInt64BE(BigInt(counter));
    const digest = createHmac('sha1', key).update(counterBytes).digest();
    const offset = digest[digest.length - 1] & 0xf;
    const binary =
      ((digest[offset] & 0x7f) << 24) |
      ((digest[offset + 1] & 0xff) << 16) |
      ((digest[offset + 2] & 0xff) << 8) |
      (digest[offset + 3] & 0xff);
    return (binary % 10 ** digits).toString().padStart(digits, '0');
  };

  private base32Decode = (input: string): Buffer => {
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
    const cleaned = input.replace(/=+$/, '').toUpperCase().replace(/\s/g, '');
    let bits = '';
    for (const character of cleaned) {
      const value = alphabet.indexOf(character);
      if (value < 0) {
        continue;
      }
      bits += value.toString(2).padStart(5, '0');
    }
    const bytes: number[] = [];
    for (let index = 0; index + 8 <= bits.length; index += 8) {
      bytes.push(parseInt(bits.slice(index, index + 8), 2));
    }
    return Buffer.from(bytes);
  };
}
