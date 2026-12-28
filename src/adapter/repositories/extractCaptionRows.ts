export const extractCaptionRows = (): {
  speaker: string | null;
  text: string;
}[] => {
  const regionSelectors = [
    '[aria-label="字幕"]',
    '[aria-label="Captions"]',
    '[aria-label="Live captions"]',
    'div[aria-live="polite"][role="region"]',
    'div[aria-live="polite"]',
    'div[jsname][aria-live]',
  ];
  const junk = [
    '会議の準備が整いました',
    'リンクをコピー',
    'ダイヤルイン',
    'PIN:',
    'として参加中',
    'ユーザーの追加',
    'content_copy',
    'person_add',
    'その他の電話番号',
    '詳細を共有',
    'meet.google.com',
    '閉じる',
    'Your meeting is ready',
    'Copy',
    'Add others',
    'Dial-in',
  ];
  const isJunk = (candidate: string): boolean =>
    candidate.length === 0 ||
    junk.some((entry) => candidate.includes(entry)) ||
    /^[a-z_]+$/.test(candidate) ||
    /^\S+@\S+$/.test(candidate) ||
    /https?:\/\//.test(candidate);
  let region: Element | null = null;
  for (const selector of regionSelectors) {
    for (const element of Array.from(document.querySelectorAll(selector))) {
      if (
        element.closest('[role="region"][aria-label="チャット"]') ||
        element.closest('[role="region"][aria-label="Chat" i]')
      ) {
        continue;
      }
      const text = ((element as HTMLElement).innerText ?? '').trim();
      if (text !== '') {
        region = element;
        break;
      }
    }
    if (region) {
      break;
    }
  }
  if (!region) {
    return [];
  }
  const rows: { speaker: string | null; text: string }[] = [];
  const seen = new Set<string>();
  for (const node of Array.from(region.querySelectorAll('div'))) {
    const text = ((node as HTMLElement).innerText ?? '').trim();
    if (text === '' || isJunk(text)) {
      continue;
    }
    if (node.querySelector('div') && node.children.length > 4) {
      continue;
    }
    if (seen.has(text)) {
      continue;
    }
    seen.add(text);
    const lines = text
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
    let speaker: string | null = null;
    let spoken = text;
    if (lines.length >= 2) {
      speaker = lines[0];
      spoken = lines.slice(1).join(' ');
    }
    rows.push({ speaker, text: spoken });
  }
  return rows;
};
