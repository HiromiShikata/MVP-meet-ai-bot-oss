import { extractCaptionRows } from './extractCaptionRows';

type FakeElementOptions = {
  ariaLabel?: string;
  ariaLive?: string;
  children?: FakeElement[];
  innerText: string;
  role?: string;
};

class FakeElement {
  readonly ariaLabel: string | undefined;
  readonly ariaLive: string | undefined;
  readonly children: FakeElement[];
  readonly innerText: string;
  readonly role: string | undefined;
  private parent: FakeElement | null = null;

  constructor(options: FakeElementOptions) {
    this.ariaLabel = options.ariaLabel;
    this.ariaLive = options.ariaLive;
    this.children = options.children ?? [];
    this.innerText = options.innerText;
    this.role = options.role;
    for (const child of this.children) {
      child.parent = this;
    }
  }

  closest = (selector: string): FakeElement | null =>
    this.matches(selector) ? this : (this.parent?.closest(selector) ?? null);

  matches = (selector: string): boolean => {
    if (selector === '[role="region"][aria-label="チャット"]') {
      return this.role === 'region' && this.ariaLabel === 'チャット';
    }
    if (selector === '[role="region"][aria-label="Chat" i]') {
      return this.role === 'region' && this.ariaLabel?.toLowerCase() === 'chat';
    }
    return false;
  };

  querySelector = (selector: string): FakeElement | null =>
    selector === 'div' && this.children.length > 0 ? this.children[0] : null;

  querySelectorAll = <ElementType extends FakeElement = FakeElement>(
    selector: string,
  ): ElementType[] => {
    if (selector !== 'div') {
      return [];
    }
    return this.children.flatMap((child) => [
      child,
      ...child.querySelectorAll(selector),
    ]) as ElementType[];
  };
}

class FakeDocument {
  constructor(private readonly elements: FakeElement[]) {}

  querySelectorAll = <ElementType extends FakeElement = FakeElement>(
    selector: string,
  ): ElementType[] => {
    const matches = this.elements.filter((element) => {
      if (selector === '[aria-label="字幕"]') {
        return element.ariaLabel === '字幕';
      }
      if (
        selector === '[aria-label="Captions"]' ||
        selector === '[aria-label="Live captions"]'
      ) {
        return element.ariaLabel === selector.slice(13, -2);
      }
      if (selector === 'div[aria-live="polite"][role="region"]') {
        return element.ariaLive === 'polite' && element.role === 'region';
      }
      if (selector === 'div[aria-live="polite"]') {
        return element.ariaLive === 'polite';
      }
      if (selector === 'div[jsname][aria-live]') {
        return element.ariaLive !== undefined;
      }
      return false;
    });
    return matches as ElementType[];
  };
}

const runWithDocument = (
  elements: FakeElement[],
): { speaker: string | null; text: string }[] => {
  const originalDocument = globalThis.document;
  globalThis.document = new FakeDocument(elements) as unknown as Document;
  try {
    return extractCaptionRows();
  } finally {
    globalThis.document = originalDocument;
  }
};

const captionRegion = (children: FakeElement[]): FakeElement =>
  new FakeElement({
    ariaLabel: '字幕',
    children,
    innerText: children.map((child) => child.innerText).join('\n'),
  });

const captionRow = (innerText: string): FakeElement =>
  new FakeElement({ innerText });

const chatMessageList = (innerText: string): FakeElement =>
  new FakeElement({ ariaLive: 'polite', innerText });

describe('extractCaptionRows', () => {
  it('returns speaker and text rows from a real caption region', () => {
    expect(
      runWithDocument([
        captionRegion([
          captionRow('Alice\nHello everyone'),
          captionRow('Bob\nGood morning'),
        ]),
      ]),
    ).toEqual([
      { speaker: 'Alice', text: 'Hello everyone' },
      { speaker: 'Bob', text: 'Good morning' },
    ]);
  });

  it.each(['チャット', 'Chat'])(
    'does not treat the %s chat message list as captions when captions are absent',
    (label) => {
      const chatRegion = new FakeElement({
        ariaLabel: label,
        children: [chatMessageList('7:48\nChat notice')],
        innerText: '7:48\nChat notice',
        role: 'region',
      });

      expect(runWithDocument([chatRegion])).toEqual([]);
    },
  );

  it('returns only caption rows when a chat region and caption region both exist', () => {
    const chatRegion = new FakeElement({
      ariaLabel: 'Chat',
      children: [chatMessageList('7:48\nChat notice')],
      innerText: '7:48\nChat notice',
      role: 'region',
    });

    expect(
      runWithDocument([
        chatRegion,
        captionRegion([captionRow('Alice\nActual caption')]),
      ]),
    ).toEqual([{ speaker: 'Alice', text: 'Actual caption' }]);
  });

  it('filters junk entries from caption rows', () => {
    expect(
      runWithDocument([
        captionRegion([
          captionRow('Copy'),
          captionRow('meet.google.com'),
          captionRow('Alice\nKeep this caption'),
        ]),
      ]),
    ).toEqual([{ speaker: 'Alice', text: 'Keep this caption' }]);
  });
});
