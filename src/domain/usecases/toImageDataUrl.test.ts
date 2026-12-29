import { toImageDataUrl } from './toImageDataUrl';

describe('toImageDataUrl', () => {
  it.each([
    ['png', 'photo.png', 'data:image/png;base64,AAEC'],
    ['jpg', 'photo.jpg', 'data:image/jpeg;base64,AAEC'],
    ['jpeg', 'photo.jpeg', 'data:image/jpeg;base64,AAEC'],
  ])('encodes a %s image as its data URL', (_name, path, expected) => {
    expect(toImageDataUrl(new Uint8Array([0, 1, 2]), path)).toBe(expected);
  });
});
