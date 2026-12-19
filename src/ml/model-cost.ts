/** A zero marginal API price does not turn a subscription or local runtime into a free provider. */
export function modelCostClass(
  id: string,
  entry: {
    provider?: string;
    tier?: string;
    requiresLocal?: boolean;
    costPer1kTokens?: { input: number; output: number };
  },
) {
  const local = /^(?:ollama|lm-studio\d*)(?:\/|$)/;
  if (
    entry.requiresLocal ||
    entry.tier === 'local' ||
    local.test(id) ||
    local.test(entry.provider ?? '')
  )
    return 'local';
  if (entry.tier === 'subscription') return 'subscription';
  const rates = entry.costPer1kTokens;
  if (rates && (rates.input !== 0 || rates.output !== 0)) return 'metered';
  return entry.tier && entry.tier !== 'free' ? 'metered' : 'free';
}

export function fallbackRank(id: string, entry: Parameters<typeof modelCostClass>[1]) {
  const kind = modelCostClass(id, entry);
  return kind === 'local' ? 2 : kind === 'metered' ? 1 : 0;
}
