export const toImageDataUrl = (
  bytes: Uint8Array,
  imagePath: string,
): string => {
  const extension = imagePath.toLowerCase().split('.').pop();
  const mimeType = extension === 'png' ? 'image/png' : 'image/jpeg';
  return `data:${mimeType};base64,${Buffer.from(bytes).toString('base64')}`;
};
