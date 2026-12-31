export const buildBotCameraScript = ({
  botImageDataUrl,
}: {
  botImageDataUrl: string;
}): string => `
(() => {
  const media = navigator.mediaDevices;
  if (!media || typeof media.getUserMedia !== 'function') return;
  const capture = media.getUserMedia.bind(media);
  const imageDataUrl = ${JSON.stringify(botImageDataUrl)};
  const decodeImage = async () => {
    const commaIndex = imageDataUrl.indexOf(',');
    const encodedImage = imageDataUrl.slice(commaIndex + 1);
    const binaryImage = atob(encodedImage);
    const imageBytes = new Uint8Array(binaryImage.length);
    for (let byteIndex = 0; byteIndex < binaryImage.length; byteIndex += 1)
      imageBytes[byteIndex] = binaryImage.charCodeAt(byteIndex);
    const mimeType = imageDataUrl.slice(5, imageDataUrl.indexOf(';'));
    return createImageBitmap(new Blob([imageBytes], { type: mimeType }));
  };
  const createCameraStream = async (constraints) => {
    const image = await decodeImage();
    const canvas = document.createElement('canvas');
    canvas.width = 640;
    canvas.height = 480;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Camera canvas context unavailable');
    const scale = Math.min(canvas.width / image.width, canvas.height / image.height);
    const width = image.width * scale;
    const height = image.height * scale;
    const x = (canvas.width - width) / 2;
    const y = (canvas.height - height) / 2;
    const drawImage = () => {
      context.clearRect(0, 0, canvas.width, canvas.height);
      context.drawImage(image, x, y, width, height);
    };
    drawImage();
    const redrawTimer = setInterval(drawImage, 100);
    const cameraStream = canvas.captureStream(30);
    const tracks = [...cameraStream.getVideoTracks()];
    if (constraints.audio) {
      const audioConstraints = { ...constraints };
      delete audioConstraints.video;
      const audioStream = await capture(audioConstraints);
      tracks.push(...audioStream.getAudioTracks());
    }
    const stream = new MediaStream(tracks);
    stream.addEventListener?.('inactive', () => clearInterval(redrawTimer), { once: true });
    return stream;
  };
  media.getUserMedia = (constraints) => {
    if (!constraints?.video) return capture(constraints);
    return createCameraStream(constraints);
  };
})();
`;
