import { rates } from './rates.js';

// A T3 turn can span many requests. Its aggregate input is never a context
// length. Estimate at standard rates only, and leave ambiguous models unknown.
export function estimate(model, usage, start) {
  const unknown = {costUsd:null};
  if (usage?.usageStatus !== 'complete' || usage.cacheCreationTokens ||
      usage.models?.length > 1 || !Number.isFinite(usage.cachedInputTokens) ||
      usage.cachedInputTokens > usage.inputTokens) return unknown;
  const key = String(model).toLowerCase().replace(/^auto[/]/, '');
  if (!Object.hasOwn(rates, key)) return unknown;
  const base = rates[key];
  const rate = base.phases ? base.phases.find(p => start &&
    (!p.from || Date.parse(p.from) <= start) && (!p.until || start < Date.parse(p.until))) : base;
  if (!rate || base.imageOutput != null) return unknown;
  const inCostUsd = (usage.inputTokens - usage.cachedInputTokens) * rate.input / 1e6;
  const cacheCostUsd = usage.cachedInputTokens * rate.cache / 1e6;
  const outCostUsd = usage.outputTokens * rate.output / 1e6;
  const costUsd = inCostUsd + cacheCostUsd + outCostUsd;
  return Number.isFinite(costUsd) ? {inCostUsd,cacheCostUsd,outCostUsd,costUsd} : unknown;
}
