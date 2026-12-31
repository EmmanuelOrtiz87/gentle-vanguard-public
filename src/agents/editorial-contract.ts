import { z } from 'zod';
import { LOCAL_EDITORIAL_MODEL } from './editorial-local.js';
const draft = z.strictObject({
  status: z.enum(['draft', 'blocked']),
  text: z.string(),
  limitations: z.array(z.string()),
});
const synthesis = draft.extend({
  evidence: z.array(z.strictObject({ sourceId: z.string(), quote: z.string() })),
});
export function editorialContract(model: string, operation: string) {
  if (
    model !== LOCAL_EDITORIAL_MODEL ||
    !['draft', 'rewrite', 'summary', 'synthesis'].includes(operation)
  )
    return;
  const schema = operation === 'synthesis' ? synthesis : draft;
  return {
    format: z.toJSONSchema(schema, { target: 'draft-7' }),
    parse(raw: string) {
      const value = schema.parse(JSON.parse(raw));
      if (value.status === 'draft' && !value.text.trim()) throw Error('Borrador vacío');
      return value;
    },
  };
}
