import { chromium, Page } from 'playwright';
import { PlaywrightMeetSessionRepository } from './PlaywrightMeetSessionRepository';
import { buildBotCameraScript } from './buildBotCameraScript';

const createRepository = (
  page: Page,
  options: Partial<
    ConstructorParameters<typeof PlaywrightMeetSessionRepository>[3]
  > = {},
  events: string[] = [],
) => {
  const repository = new PlaywrightMeetSessionRepository(
    { writeLine: () => undefined, event: (message) => events.push(message) },
    { generate: () => '654321' },
    { read: () => null },
    { headful: false, screenshotDir: '/tmp', ...options },
  );
  (repository as unknown as { page: Page }).page = page;
  return repository;
};

const cameraPage = (labels: string[]) => {
  const clicks: string[] = [];
  const page = {
    locator: (selector: string) => ({
      first: () => ({
        waitFor: async () => {
          if (!labels.some((label) => selector.includes(label)))
            throw new Error('not found');
        },
        click: async () => {
          const label = labels.find((candidate) =>
            selector.includes(candidate),
          );
          if (label) clicks.push(label);
        },
      }),
    }),
    screenshot: async () => undefined,
  };
  return { page: page as unknown as Page, clicks };
};

describe('PlaywrightMeetSessionRepository bot camera', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('keeps the camera off when botImageDataUrl is null', async () => {
    const fake = cameraPage(['Turn off camera']);
    const events: string[] = [];
    const repository = createRepository(
      fake.page,
      { botImageDataUrl: null },
      events,
    );

    await repository.disableCamera();

    expect(fake.clicks).toEqual(['Turn off camera']);
    expect(events).toContain('Camera turned off.');
  });

  it('turns the configured bot camera on instead of disabling it', async () => {
    const fake = cameraPage(['Turn on camera']);
    const events: string[] = [];
    const repository = createRepository(
      fake.page,
      {
        botImageDataUrl: 'data:image/png;base64,image',
      },
      events,
    );

    await repository.disableCamera();

    expect(fake.clicks).toEqual(['Turn on camera']);
    expect(events).toContain('Camera turned on.');
  });

  it.each([
    { name: 'CDP without voice audio devices', cdp: true, voice: false },
    { name: 'CDP with voice audio devices', cdp: true, voice: true },
    {
      name: 'new browser without voice audio devices',
      cdp: false,
      voice: false,
    },
    { name: 'new browser with voice audio devices', cdp: false, voice: true },
  ])(
    'registers the bot camera script after audio setup on every launch path: $name',
    async ({ cdp, voice }) => {
      const addInitScript = jest.fn(async (script: unknown) => {
        void script;
      });
      const page = { addInitScript } as unknown as Page;
      const repository = createRepository(page, {
        botImageDataUrl: 'data:image/png;base64,image',
        voiceAudioDevices: voice
          ? {
              speakerSinkName: 'speaker',
              meetingAudioSourceName: 'meeting',
              micSinkName: 'mic',
              micCaptureSourceName: 'capture',
            }
          : undefined,
        chromeCdpEndpoint: cdp ? 'http://127.0.0.1:9222' : null,
      });
      (repository as unknown as { page: Page | null }).page = null;
      const installAudioRouting = jest
        .spyOn(
          repository as unknown as {
            installAudioRouting: (targetPage: Page) => Promise<void>;
          },
          'installAudioRouting',
        )
        .mockImplementation(async (targetPage) => {
          await targetPage.addInitScript(() => undefined);
        });

      if (cdp) {
        const browserSession = {
          send: jest.fn(async () => ({ targetId: 'target' })),
          detach: jest.fn(async () => undefined),
        };
        const browserPage = { addInitScript } as unknown as Page;
        const context = {
          pages: jest.fn(() => [browserPage]),
          newCDPSession: jest.fn(async () => ({
            send: jest.fn(async () => ({ targetInfo: { targetId: 'target' } })),
            detach: jest.fn(async () => undefined),
          })),
        };
        const browser = {
          contexts: jest.fn(() => [context]),
          isConnected: jest.fn(() => true),
          newBrowserCDPSession: jest.fn(async () => browserSession),
        };
        jest
          .spyOn(chromium, 'connectOverCDP')
          .mockResolvedValue(browser as never);
        await repository.launch('/unused', null);
        expect(installAudioRouting).toHaveBeenCalledWith(browserPage);
      } else {
        const context = {
          grantPermissions: jest.fn(async () => undefined),
          newPage: jest.fn(async () => page),
        };
        jest
          .spyOn(chromium, 'launchPersistentContext')
          .mockResolvedValue(context as never);
        await repository.launch('/unused', null);
        expect(installAudioRouting).toHaveBeenCalledWith(page);
      }

      expect(addInitScript).toHaveBeenCalledTimes(2);
      expect(addInitScript.mock.invocationCallOrder[0]).toBeLessThan(
        addInitScript.mock.invocationCallOrder[1],
      );
      expect(addInitScript.mock.calls[1][0]).toBe(
        buildBotCameraScript({
          botImageDataUrl: 'data:image/png;base64,image',
        }),
      );
    },
  );
});
