/** Ignore only the generated header dates, never timestamps in the session body. */
export function summaryContent(text: string) {
  return text
    .replaceAll('\r\n', '\n')
    .replace(/^---\ncreated: [^\n]+\n/, '---\n')
    .replace(
      /^(---\ntags: [^\n]+\nsession_id: [^\n]+\n---\n\n# Session Summary: [^\n]+\n\n)\*\*Generated\*\*: [^\n]+/,
      '$1',
    );
}
