import { RealSleeper } from './RealSleeper';

describe('RealSleeper', () => {
  it('resolves after roughly the requested delay', async () => {
    const sleeper = new RealSleeper();
    const start = Date.now();
    await sleeper.sleep(30);
    expect(Date.now() - start).toBeGreaterThanOrEqual(20);
  });

  it('resolves immediately for a non-positive delay', async () => {
    const sleeper = new RealSleeper();
    const start = Date.now();
    await sleeper.sleep(0);
    expect(Date.now() - start).toBeLessThan(20);
  });
});
