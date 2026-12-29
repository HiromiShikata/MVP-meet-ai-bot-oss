export type RecordingOverlayScriptOptions = {
  facilitatorName: string;
  companyName?: string;
  botImageDataUrl: string | null;
  overlayIdAttribute: string;
  participantNames?: string[];
};

export const buildRecordingOverlayScript = ({
  facilitatorName,
  companyName = '',
  botImageDataUrl,
  overlayIdAttribute,
  participantNames = ['相手'],
}: RecordingOverlayScriptOptions): string => `(() => {
  const overlayId = ${JSON.stringify(overlayIdAttribute)};
  const facilitatorName = ${JSON.stringify(facilitatorName)};
  const companyName = ${JSON.stringify(companyName)};
  const botImageDataUrl = ${JSON.stringify(botImageDataUrl)};
  const initialParticipants = ${JSON.stringify(participantNames)};
  const existingOverlay = document.getElementById(overlayId);
  if (existingOverlay && existingOverlay.parentElement) {
    existingOverlay.__recordingOverlayCleanup?.();
    existingOverlay.parentElement.removeChild(existingOverlay);
  }

  const overlay = document.createElement('div');
  overlay.setAttribute('id', overlayId);
  overlay.style.position = 'fixed';
  overlay.style.inset = '0';
  overlay.style.pointerEvents = 'none';
  overlay.style.zIndex = '2147483647';
  overlay.style.display = 'flex';
  overlay.style.flexDirection = 'column';
  overlay.style.padding = '16px';
  overlay.style.boxSizing = 'border-box';
  overlay.style.gap = '12px';
  overlay.style.background = '#1B2A41';
  overlay.style.opacity = '1';
  overlay.style.color = '#FFFFFF';
  overlay.style.fontFamily = 'Noto Sans JP, Noto Sans CJK JP, sans-serif';

  const tilesContainer = document.createElement('div');
  tilesContainer.style.display = 'flex';
  tilesContainer.style.flex = '1';
  tilesContainer.style.gap = '16px';
  tilesContainer.style.minHeight = '0';
  overlay.appendChild(tilesContainer);

  const caption = document.createElement('div');
  caption.setAttribute('data-recording-overlay-caption', 'true');
  caption.style.height = '110px';
  caption.style.flex = '0 0 110px';
  caption.style.background = 'rgba(0, 0, 0, 0.55)';
  caption.style.color = '#FFFFFF';
  caption.style.fontSize = '24px';
  caption.style.lineHeight = '1.4';
  caption.style.padding = '10px 16px';
  caption.style.boxSizing = 'border-box';
  caption.style.overflow = 'hidden';
  caption.style.display = '-webkit-box';
  caption.style.webkitBoxOrient = 'vertical';
  caption.style.webkitLineClamp = '2';
  overlay.appendChild(caption);

  let activeSpeaker = null;
  let captionTimeout = null;
  let participantTimer = null;
  let participantSignature = JSON.stringify(initialParticipants);
  const createTile = (name, isBot) => {
    const tile = document.createElement('div');
    tile.setAttribute('data-recording-overlay-tile', 'true');
    tile.style.flex = '1 1 0';
    tile.style.width = '0';
    tile.style.height = '100%';
    tile.style.minWidth = '0';
    tile.style.position = 'relative';
    tile.style.display = 'flex';
    tile.style.flexDirection = 'column';
    tile.style.alignItems = 'center';
    tile.style.justifyContent = 'center';
    tile.style.boxSizing = 'border-box';
    tile.style.border = '4px solid transparent';
    tile.style.borderRadius = '12px';
    tile.style.background = isBot ? '#1B2A41' : '#22344F';
    tile.style.backgroundColor = '#1B2A41';
    tile.style.color = '#FFFFFF';
    tile.style.overflow = 'hidden';

    if (isBot && botImageDataUrl) {
      const image = document.createElement('img');
      image.src = botImageDataUrl;
      image.style.maxWidth = '70%';
      image.style.maxHeight = companyName ? '62%' : '70%';
      image.style.objectFit = 'contain';
      image.style.transform = 'none';
      tile.appendChild(image);
    } else {
      const initial = document.createElement('span');
      initial.textContent = Array.from(name)[0] || '?';
      initial.style.width = '160px';
      initial.style.height = '160px';
      initial.style.borderRadius = '50%';
      initial.style.background = isBot ? '#FFFFFF' : '#1AA3C2';
      initial.style.color = isBot ? '#1B2A41' : '#FFFFFF';
      initial.style.display = 'flex';
      initial.style.alignItems = 'center';
      initial.style.justifyContent = 'center';
      initial.style.fontSize = '72px';
      tile.appendChild(initial);
    }

    const label = document.createElement('span');
    label.setAttribute('data-recording-overlay-name', 'true');
    label.textContent = name;
    label.style.position = 'absolute';
    label.style.left = '12px';
    label.style.bottom = '10px';
    label.style.fontSize = '20px';
    label.style.background = 'rgba(0, 0, 0, 0.45)';
    label.style.padding = '2px 10px';
    tile.appendChild(label);
    if (isBot && companyName) {
      const company = document.createElement('span');
      company.textContent = companyName;
      company.style.position = 'absolute';
      company.style.left = '12px';
      company.style.bottom = '44px';
      company.style.fontSize = '18px';
      company.style.background = 'rgba(0, 0, 0, 0.45)';
      company.style.padding = '2px 10px';
      tile.appendChild(company);
    }
    if (activeSpeaker === name) tile.style.borderColor = '#4FC3F7';
    return tile;
  };

  const setParticipants = (names) => {
    while (tilesContainer.children.length > 0) {
      tilesContainer.removeChild(tilesContainer.children[0]);
    }
    tilesContainer.appendChild(createTile(facilitatorName, true));
    names.forEach((name) => {
      if (name !== facilitatorName) tilesContainer.appendChild(createTile(name, false));
    });
  };

  const readParticipantNames = () => {
    if (typeof document.querySelectorAll !== 'function') return null;
    const tiles = Array.from(document.querySelectorAll('[data-participant-id]'));
    const botTileIds = new Set(
      tiles
        .filter((tile) =>
          Array.from(tile.querySelectorAll('button')).some((button) =>
            /背景とエフェクト|background and effects/i.test(
              (button.getAttribute('aria-label') ?? '') +
                ' ' +
                (button.textContent ?? ''),
            ),
          ),
        )
        .map((tile) => tile.getAttribute('data-participant-id')),
    );
    const names = [];
    tiles.forEach((tile) => {
      if (botTileIds.has(tile.getAttribute('data-participant-id'))) return;
      const name = Array.from(tile.querySelectorAll('*'))
        .find((element) => element.className === 'notranslate')
        ?.textContent?.trim() || '';
      if (name && name !== 'あなた' && name !== 'You') {
        names.push(name);
      }
    });
    return { names, tileCount: tiles.length };
  };

  const syncParticipants = () => {
    const result = readParticipantNames();
    if (!result) return;
    if (result.tileCount > 0 || result.names.length > 0) {
      const nextSignature = JSON.stringify(result.names);
      if (nextSignature !== participantSignature) {
        participantSignature = nextSignature;
        setParticipants(result.names);
      }
    }
  };

  window.__setRecordingCaption = (speaker, text) => {
    caption.textContent = speaker === '' && text === '' ? '' : speaker + ': ' + text;
    if (captionTimeout !== null) clearTimeout(captionTimeout);
    captionTimeout = setTimeout(() => {
      caption.textContent = '';
      captionTimeout = null;
    }, 5000);
  };
  window.__setRecordingActiveSpeaker = (speaker) => {
    activeSpeaker = speaker;
    if (captionTimeout !== null) clearTimeout(captionTimeout);
    if (speaker === null) {
      captionTimeout = setTimeout(() => {
        caption.textContent = '';
        captionTimeout = null;
      }, 5000);
    } else {
      captionTimeout = null;
    }
    Array.from(tilesContainer.children).forEach((tile) => {
      const tileName = Array.from(tile.children).find(
        (child) => child.tagName === 'SPAN' && child.textContent === speaker,
      );
      tile.style.borderColor = tileName ? '#4FC3F7' : 'transparent';
    });
  };
  window.__setRecordingSpeaker = window.__setRecordingActiveSpeaker;
  window.__setRecordingParticipants = (names) => {
    participantSignature = JSON.stringify(names);
    setParticipants(names);
  };
  overlay.__recordingOverlayCleanup = () => {
    if (captionTimeout !== null) clearTimeout(captionTimeout);
    if (participantTimer !== null) clearInterval(participantTimer);
  };
  window.__removeRecordingOverlay = () => {
    overlay.__recordingOverlayCleanup();
    if (overlay.parentElement) overlay.parentElement.removeChild(overlay);
  };
  setParticipants(initialParticipants);
  document.body.appendChild(overlay);
  if (typeof document.querySelectorAll === 'function') {
    syncParticipants();
    participantTimer = setInterval(syncParticipants, 500);
    participantTimer.unref?.();
  }
})();`;
