/** Laboratory grammar. Only explicit @handles and ISO calendar dates are recognized. */
export function intent(text: string) {
  const source = text.toLowerCase().normalize('NFC');
  const handles = [...source.matchAll(/(?:^|\s)@([a-z][a-z0-9_]*)(?=\s|$)/gu)].map((v) => v[1]);
  const dates = source.match(/\b\d{4}-\d{2}-\d{2}\b/g) ?? [];
  const content = source
    .replace(/(?:^|\s)@[a-z][a-z0-9_]*(?=\s|$)|\b\d{4}-\d{2}-\d{2}\b/gu, ' ')
    .trim();
  const words =
    content
      .normalize('NFD')
      .replace(/\p{M}/gu, '')
      .match(/[a-z]+(?:['’]t)?/g) ?? [];
  const denied = words.some((w) =>
    /^(?:no|not|nao|sin|sem|without|never|nunca|jamas|except|exceto|excepto|today|tomorrow|ayer|hoy|manana|amanha|hoje)$|n['’]t$/.test(
      w,
    ),
  );
  const valid =
    !!words.length &&
    !denied &&
    !/[@\d]/.test(content) &&
    handles.length <= 1 &&
    dates.length <= 1 &&
    dates.every(
      (d) => Number.isFinite(Date.parse(d)) && new Date(d).toISOString().slice(0, 10) === d,
    );
  return { content, valid, recipient: handles[0], date: dates[0] };
}
export function compatible(query: string, document: string) {
  const q = intent(query),
    d = intent(document);
  return (
    q.valid &&
    d.valid &&
    (!q.recipient || q.recipient === d.recipient) &&
    (!q.date || q.date === d.date)
  );
}
