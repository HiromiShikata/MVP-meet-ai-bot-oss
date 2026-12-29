#!/usr/bin/env node
import { chromium } from 'playwright';
import { nodeCommandRunner } from '../../repositories/NodeCommandRunner';
import { PipeWireVoiceAudioDeviceRepository } from '../../repositories/PipeWireVoiceAudioDeviceRepository';
import { RealSleeper } from '../../repositories/RealSleeper';

const runSelfCheck = async (): Promise<void> => {
  const devices = await new PipeWireVoiceAudioDeviceRepository(
    nodeCommandRunner,
    new RealSleeper(),
    () => Date.now(),
  ).ensureVirtualDevices();
  const browser = await chromium.launch({ headless: false });
  try {
    const page = await browser.newPage();
    await page.goto('about:blank');
    const browserVersion = browser.version();
    process.stdout.write(
      `${JSON.stringify({
        devices,
        browserVersion,
        headless: false,
      })}\n`,
    );
  } finally {
    await browser.close();
  }
};

runSelfCheck().then(
  () => process.exit(0),
  (error: unknown) => {
    process.stderr.write(
      `self-check failed: ${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exit(1);
  },
);
