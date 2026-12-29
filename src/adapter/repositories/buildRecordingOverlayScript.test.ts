import { buildRecordingOverlayScript } from './buildRecordingOverlayScript';
import { chromium } from 'playwright';

type RecordingElement = {
  tagName: string;
  children: RecordingElement[];
  parentElement: RecordingElement | null;
  style: Record<string, string>;
  attributes: Record<string, string>;
  textContent: string;
  src: string;
  id: string;
  appendChild: (child: RecordingElement) => RecordingElement;
  removeChild: (child: RecordingElement) => RecordingElement;
  setAttribute: (name: string, value: string) => void;
  querySelector: (selector: string) => RecordingElement | null;
};

const camelCase = (name: string) =>
  name.replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase());

const createEnvironment = () => {
  const elements: RecordingElement[] = [];
  let innerHtmlWrites = 0;
  const makeElement = (tagName: string): RecordingElement => {
    const style: Record<string, string> = {};
    Object.defineProperty(style, 'cssText', {
      set(value: string) {
        value.split(';').forEach((declaration) => {
          const [property, ...values] = declaration.split(':');
          if (!property || values.length === 0) return;
          const cssProperty = property.trim();
          const cssValue = values.join(':').trim();
          style[camelCase(cssProperty)] = cssValue;
          if (cssProperty === 'inset') {
            style.top = cssValue;
            style.right = cssValue;
            style.bottom = cssValue;
            style.left = cssValue;
          }
        });
      },
    });
    Object.defineProperty(style, 'inset', {
      set(value: string) {
        style.top = value;
        style.right = value;
        style.bottom = value;
        style.left = value;
      },
    });
    const element: RecordingElement = {
      tagName: tagName.toUpperCase(),
      children: [],
      parentElement: null,
      style,
      attributes: {},
      textContent: '',
      src: '',
      id: '',
      appendChild(child: RecordingElement) {
        child.parentElement = element;
        element.children.push(child);
        return child;
      },
      removeChild(child: RecordingElement) {
        const index = element.children.indexOf(child);
        if (index >= 0) element.children.splice(index, 1);
        child.parentElement = null;
        return child;
      },
      setAttribute(name: string, value: string) {
        element.attributes[name] = value;
        if (name === 'id') element.id = value;
      },
      querySelector(selector: string) {
        if (selector === 'span') {
          return (
            [...element.children]
              .reverse()
              .find((child) => child.tagName === 'SPAN') ?? null
          );
        }
        return null;
      },
    };
    Object.defineProperty(element, 'innerHTML', {
      set() {
        innerHtmlWrites += 1;
      },
    });
    elements.push(element);
    return element;
  };
  const body = makeElement('body');
  const descendants = (root: RecordingElement): RecordingElement[] =>
    root.children.flatMap((child) => [child, ...descendants(child)]);
  const document = {
    body,
    createElement: jest.fn(makeElement),
    getElementById: (id: string) =>
      descendants(body).find((element) => element.id === id) ?? null,
  };
  return { document, elements, innerHtmlWrites: () => innerHtmlWrites };
};

const textIn = (element: RecordingElement): string[] => [
  element.textContent,
  ...element.children.flatMap(textIn),
];

const install = (
  options: Parameters<typeof buildRecordingOverlayScript>[0] & {
    participantNames?: string[];
  },
) => {
  const environment = createEnvironment();
  const window: Record<string, unknown> = {};
  const script = buildRecordingOverlayScript(options);
  new Function('document', 'window', script)(environment.document, window);
  return { ...environment, window, script };
};

const overlay = (environment: ReturnType<typeof install>) =>
  environment.document.body.children[0];

const tiles = (environment: ReturnType<typeof install>) =>
  environment.elements.filter(
    (element) =>
      element.tagName === 'DIV' &&
      element.parentElement !== null &&
      element.attributes['data-recording-overlay-tile'] === 'true',
  );

describe('buildRecordingOverlayScript', () => {
  const options = {
    facilitatorName: '案内役',
    companyName: 'サンプル製作所',
    botImageDataUrl: 'data:image/png;base64,AA==',
    overlayIdAttribute: 'recording-overlay',
    participantNames: ['山田'],
  };

  it('appends one fixed, non-interactive full-viewport overlay above Meet', () => {
    const environment = install(options);
    expect(environment.document.body.children).toHaveLength(1);
    expect(overlay(environment).style).toMatchObject({
      position: 'fixed',
      pointerEvents: 'none',
      top: '0',
      right: '0',
      bottom: '0',
      left: '0',
    });
    expect(Number(overlay(environment).style.zIndex)).toBeGreaterThan(
      2147483000,
    );
  });

  it('renders the bot and the supplied Meet participant as equal side-by-side tiles', () => {
    const environment = install(options);
    expect(tiles(environment)).toHaveLength(2);
    expect(tiles(environment).map(textIn)).toEqual(
      expect.arrayContaining([
        expect.arrayContaining(['案内役']),
        expect.arrayContaining(['山田']),
      ]),
    );
    expect(tiles(environment)[0].style.width).toBe(
      tiles(environment)[1].style.width,
    );
    expect(tiles(environment)[0].style.height).toBe(
      tiles(environment)[1].style.height,
    );
    expect(tiles(environment)[0].parentElement?.style.display).toBe('flex');
  });

  it('covers the entire recording viewport with the opaque recording background', () => {
    const environment = install(options);

    expect(overlay(environment).style).toMatchObject({
      background: '#1B2A41',
    });
    expect(overlay(environment).style.padding).toBe('16px');
    expect(overlay(environment).style.gap).toBe('12px');
  });

  it('renders an opaque background at every corner and tile gap at 1280x720', async () => {
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage({
        viewport: { width: 1280, height: 720 },
      });
      await page.setContent('<body></body>');
      await page.evaluate(
        (script) => new Function(script)(),
        buildRecordingOverlayScript(options),
      );

      const backgroundColors = await page.evaluate(() => {
        const recordingOverlay = document.getElementById('recording-overlay')!;
        const tile = recordingOverlay.querySelectorAll(
          '[data-recording-overlay-tile="true"]',
        )[1]!;
        return [
          getComputedStyle(recordingOverlay).backgroundColor,
          getComputedStyle(tile).backgroundColor,
        ];
      });

      expect(backgroundColors).toEqual(['rgb(27, 42, 65)', 'rgb(27, 42, 65)']);
    } finally {
      await browser.close();
    }
  });

  it('renders the configured bot image, facilitator name, and company name once each', () => {
    const environment = install(options);
    const botTile = tiles(environment).find((tile) =>
      textIn(tile).includes(options.facilitatorName),
    );

    expect(botTile).toBeDefined();
    expect(textIn(botTile!)).toEqual(
      expect.arrayContaining([options.facilitatorName, options.companyName]),
    );
    expect(
      textIn(botTile!).filter((text) => text === options.facilitatorName),
    ).toHaveLength(1);
    expect(
      textIn(botTile!).filter((text) => text === options.companyName),
    ).toHaveLength(1);
    expect(
      botTile!.children.filter(
        (child) =>
          child.tagName === 'IMG' && child.src === options.botImageDataUrl,
      ),
    ).toHaveLength(1);
  });

  it('uses the supplied image only for the bot tile and otherwise uses its initial', () => {
    const withImage = install(options);
    expect(
      withImage.elements.some(
        (element) =>
          element.tagName === 'IMG' && element.src === options.botImageDataUrl,
      ),
    ).toBe(true);

    const withoutImage = install({ ...options, botImageDataUrl: null });
    expect(
      withoutImage.elements.some((element) => element.tagName === 'IMG'),
    ).toBe(false);
    expect(textIn(tiles(withoutImage)[0])).toContain('案');
  });

  it('replaces the caption strip with the latest speaker and text', () => {
    const environment = install(options);
    const setCaption = environment.window.__setRecordingCaption as (
      speaker: string,
      text: string,
    ) => void;
    setCaption('山田', '最初の発言');
    setCaption('案内役', '次の発言');
    const captions = environment.elements.filter(
      (element) =>
        element.attributes['data-recording-overlay-caption'] === 'true',
    );
    expect(captions).toHaveLength(1);
    expect(textIn(captions[0])).toEqual(['案内役: 次の発言']);
  });

  it('removes the overlay safely even when removal is requested twice', () => {
    const environment = install(options);
    const remove = environment.window.__removeRecordingOverlay as () => void;
    remove();
    expect(environment.document.body.children).toHaveLength(0);
    expect(remove).not.toThrow();
  });

  it('builds only div, img, and span nodes without innerHTML', () => {
    const environment = install(options);
    expect(environment.innerHtmlWrites()).toBe(0);
    expect(
      environment.elements
        .filter((element) => element.tagName !== 'BODY')
        .every((element) => ['DIV', 'IMG', 'SPAN'].includes(element.tagName)),
    ).toBe(true);
  });

  it('keeps exactly one overlay when its script is run twice', () => {
    const environment = createEnvironment();
    const window: Record<string, unknown> = {};
    const script = buildRecordingOverlayScript(options);
    new Function('document', 'window', script)(environment.document, window);
    new Function('document', 'window', script)(environment.document, window);
    expect(environment.document.body.children).toHaveLength(1);
  });

  it('follows participantNames for one and three guests with equal tile dimensions', () => {
    for (const participantNames of [['山田'], ['山田', '鈴木', '田中']]) {
      const environment = install({ ...options, participantNames });
      expect(tiles(environment)).toHaveLength(participantNames.length + 1);
      expect(
        new Set(tiles(environment).map((tile) => tile.style.width)).size,
      ).toBe(1);
      expect(
        new Set(tiles(environment).map((tile) => tile.style.height)).size,
      ).toBe(1);
      participantNames.forEach((name) =>
        expect(
          tiles(environment).some((tile) => textIn(tile).includes(name)),
        ).toBe(true),
      );
    }
  });

  it('adds and removes tiles using the current Meet display names', () => {
    const environment = install({ ...options, participantNames: ['山田'] });
    const setParticipants = environment.window.__setRecordingParticipants as (
      names: string[],
    ) => void;

    setParticipants(['山田', '鈴木']);
    expect(tiles(environment).map(textIn).flat()).toEqual(
      expect.arrayContaining(['山田', '鈴木']),
    );
    expect(tiles(environment)).toHaveLength(3);

    setParticipants(['鈴木']);
    expect(tiles(environment)).toHaveLength(2);
    expect(tiles(environment).map(textIn).flat()).not.toContain('山田');
  });

  it('highlights only the active speaker tile and clears the highlight when speech ends', () => {
    jest.useFakeTimers();
    try {
      const environment = install({ ...options, participantNames: ['山田'] });
      const setActiveSpeaker = environment.window.__setRecordingSpeaker as (
        name: string | null,
      ) => void;

      setActiveSpeaker('山田');
      const participantTile = tiles(environment).find((tile) =>
        textIn(tile).includes('山田'),
      );
      const botTile = tiles(environment).find((tile) =>
        textIn(tile).includes(options.facilitatorName),
      );
      expect(participantTile?.style.borderColor).toBe('#4FC3F7');
      expect(botTile?.style.borderColor).not.toBe('#4FC3F7');

      setActiveSpeaker(null);
      expect(participantTile?.style.borderColor).not.toBe('#4FC3F7');
    } finally {
      jest.runOnlyPendingTimers();
      jest.useRealTimers();
    }
  });

  it('highlights a participant tile when its initial circle precedes its name label', async () => {
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage();
      await page.setContent('<body></body>');
      await page.evaluate(
        ({ script, participantName }) => {
          new Function(script)();
          (
            window as unknown as {
              __setRecordingActiveSpeaker: (name: string) => void;
            }
          ).__setRecordingActiveSpeaker(participantName);
        },
        {
          script: buildRecordingOverlayScript({
            ...options,
            botImageDataUrl: null,
            participantNames: ['山田'],
          }),
          participantName: '山田',
        },
      );

      const borderColors = await page.evaluate(() =>
        Array.from(
          document.querySelectorAll('[data-recording-overlay-tile="true"]'),
        ).map((tile) => getComputedStyle(tile).borderTopColor),
      );

      expect(borderColors).toEqual(['rgba(0, 0, 0, 0)', 'rgb(79, 195, 247)']);
    } finally {
      await browser.close();
    }
  });

  it('uses the 720p recording dimensions and the required readable participant sizes', () => {
    const environment = install({ ...options, botImageDataUrl: null });
    const participantTile = tiles(environment).find((tile) =>
      textIn(tile).includes('山田'),
    )!;
    const initial = participantTile.children.find(
      (child) => child.style.borderRadius === '50%',
    )!;
    const label = participantTile.children.find(
      (child) => child.textContent === '山田',
    )!;
    const caption = environment.elements.find(
      (element) =>
        element.attributes['data-recording-overlay-caption'] === 'true',
    )!;

    expect(initial.style.width).toBe('160px');
    expect(initial.style.height).toBe('160px');
    expect(initial.style.fontSize).toBe('72px');
    expect(label.style.fontSize).toBe('20px');
    expect(label.style.position).toBe('absolute');
    expect(label.style.left).toBe('12px');
    expect(label.style.bottom).toBe('10px');
    expect(caption.style.fontSize).toBe('24px');
  });

  it('clears a completed caption five seconds after the last speech', () => {
    jest.useFakeTimers();
    try {
      const environment = install(options);
      const setCaption = environment.window.__setRecordingCaption as (
        speaker: string,
        text: string,
      ) => void;
      setCaption('山田', '話し終わった発言');
      (
        environment.window.__setRecordingActiveSpeaker as (
          speaker: string | null,
        ) => void
      )(null);
      jest.advanceTimersByTime(4999);
      expect(
        textIn(
          environment.elements.find(
            (element) =>
              element.attributes['data-recording-overlay-caption'] === 'true',
          )!,
        ),
      ).toEqual(['山田: 話し終わった発言']);
      jest.advanceTimersByTime(1);
      expect(
        textIn(
          environment.elements.find(
            (element) =>
              element.attributes['data-recording-overlay-caption'] === 'true',
          )!,
        ),
      ).toEqual(['']);
    } finally {
      jest.useRealTimers();
    }
  });

  it('keeps captions to a fixed two-line area and replaces the same utterance instead of stacking it', () => {
    const environment = install(options);
    const setCaption = environment.window.__setRecordingCaption as (
      speaker: string,
      text: string,
    ) => void;
    setCaption('山田', '一行目\n二行目\n三行目');
    setCaption('山田', '更新された発言');

    const captions = environment.elements.filter(
      (element) =>
        element.attributes['data-recording-overlay-caption'] === 'true',
    );
    expect(captions).toHaveLength(1);
    expect(captions[0].style.height).toBeDefined();
    expect(captions[0].style.overflow).toBe('hidden');
    expect(textIn(captions[0])).toEqual(['山田: 更新された発言']);
  });

  it('puts the facilitator initial in a circle when no bot image is available', () => {
    const environment = install({ ...options, botImageDataUrl: null });
    const botTile = tiles(environment).find((tile) =>
      textIn(tile).includes('案内役'),
    );
    const initialCircle = botTile?.children.find(
      (child) =>
        child.style.borderRadius === '50%' && child.textContent === '案',
    );
    expect(initialCircle).toBeDefined();
  });

  it('gives the bot tile the same background as its picture', () => {
    const environment = install(options);
    const botTile = tiles(environment).find((tile) =>
      textIn(tile).includes(options.facilitatorName),
    );
    expect(botTile?.style.background).toBe('#1B2A41');
  });

  it('uses distinct dark backgrounds for the bot and customer tiles', () => {
    const environment = install(options);
    const botTile = tiles(environment).find((tile) =>
      textIn(tile).includes(options.facilitatorName),
    );
    const customerTile = tiles(environment).find((tile) =>
      textIn(tile).includes('山田'),
    );

    expect(botTile?.style.background).toBe('#1B2A41');
    expect(customerTile?.style.background).toBe('#22344F');
  });

  it('empties the caption when an empty caption is set', () => {
    const environment = install(options);
    const setCaption = environment.window.__setRecordingCaption as (
      speaker: string,
      text: string,
    ) => void;
    setCaption('山田', 'はい');
    setCaption('', '');

    expect(textIn(overlay(environment))).not.toContain(': ');
    expect(textIn(overlay(environment))).not.toContain('山田: はい');
  });
});
