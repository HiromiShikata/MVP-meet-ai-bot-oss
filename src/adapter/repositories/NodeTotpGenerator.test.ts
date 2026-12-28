import { NodeTotpGenerator } from './NodeTotpGenerator';

const SEED_BASE32 = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';

describe('NodeTotpGenerator', () => {
  const generator = new NodeTotpGenerator();

  it.each<[number, string]>([
    [59, '287082'],
    [1111111109, '081804'],
    [1111111111, '050471'],
    [1234567890, '005924'],
    [2000000000, '279037'],
    [20000000000, '353130'],
  ])('matches the RFC 6238 vector at T=%is', (seconds, expected) => {
    expect(generator.generate(SEED_BASE32, 30, 6, seconds * 1000)).toBe(
      expected,
    );
  });

  it('produces a six-digit numeric code for the current time', () => {
    expect(generator.generate(SEED_BASE32)).toMatch(/^\d{6}$/);
  });
});
