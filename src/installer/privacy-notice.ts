/** Render the headings, inline code and HTTPS links used in installer-privacy.md for NSIS. */
export function renderPrivacyNotice(markdown: string): string {
  const notice = markdown
    .replace(/^\uFEFF/, '')
    .trim()
    .split(/\r?\n\s*\r?\n/)
    .map((paragraph) =>
      paragraph
        .replace(/^#{1,6}\s+/, '')
        .replace(/\s*\r?\n\s*/g, ' ')
        .replace(/\[([^\]]+)\]\((https:\/\/[^)]+)\)/g, '$1 ($2)')
        .replace(/`([^`]+)`/g, '$1'),
    )
    .join('\r\n\r\n');
  if (!notice) throw new Error('Missing installer privacy notice');
  return notice;
}
