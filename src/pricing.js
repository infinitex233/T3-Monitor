import { computeStepCost, resolveModelInfo, resolvePricingAt, resolveStepPricing } from '../backend/model-pricing.mjs';
import { MODEL_PRICING } from '../backend/pricing-catalog.mjs';
import { stripProviderPrefix } from '../shared/model-identity.mjs';

// Preserve built-in auto/codex routing lookups and strip provider prefixes for known families.
const catalogId = model => stripProviderPrefix(
  String(model || '').replace(/^(?:auto\/|codex\/(?=gpt-))/i, '')
);

// Resolve exact routed IDs before AGY can fall back to a placeholder's price.
// Leave unknown slugs and orchestrator aliases to the native resolver.
function nativeCatalogId(raw) {
  const id = stripProviderPrefix(raw);
  return id !== raw && MODEL_PRICING[id.toLowerCase()] ? id : raw;
}

export function identify(model, atMs, native) {
  const id = catalogId(model);
  const info = resolveModelInfo(nativeCatalogId(native?.modelKey) || id, undefined, native?.apiProvider,
    native?.modelDisplayName, nativeCatalogId(native?.responseModel), atMs);
  return { modelLabel:info.label || id, modelShort:info.shortName || id, modelUpstream:model,
    price:native ? info.pricing : MODEL_PRICING[id.toLowerCase()] };
}

export function estimate(model, usage, start, request = false, native, resolved = identify(model, start, native)) {
  const unknown = {costUsd:null};
  if (usage?.usageStatus !== 'complete' || usage.cacheCreationTokens ||
      usage.models?.length > 1 || ![usage.inputTokens, usage.cachedInputTokens, usage.outputTokens]
        .every(n => Number.isSafeInteger(n) && n >= 0) || usage.cachedInputTokens > usage.inputTokens) return unknown;
  const {price} = resolved;
  // A multi-request sum cannot establish which prompts crossed a long-context tier.
  if (!price || price.imageOutput != null || (price.phases && !start) ||
      (!request && usage.inputTokens > price.longContext?.threshold)) return unknown;
  const step = {createdAtMs:start,inputTokens:usage.inputTokens - usage.cachedInputTokens,
    cacheReadTokens:usage.cachedInputTokens,outputTokens:usage.outputTokens};
  const rate = resolveStepPricing(step, price);
  const costUsd = computeStepCost(step, rate);
  if (!Number.isFinite(costUsd)) return unknown;
  return { costUsd, savedCostUsd:step.cacheReadTokens * Math.max(0, rate.input - rate.cache) / 1e6,
    inCostUsd:step.inputTokens * rate.input / 1e6,
    cacheCostUsd:step.cacheReadTokens * rate.cache / 1e6, outCostUsd:step.outputTokens * rate.output / 1e6 };
}

export function priceUsageBucket(bucket, atMs) {
  const { records, model, costSource, costUsd, totals } = bucket;
  const unpricedCalls = bucket.unpricedRecords ?? (costSource === 'unpriced' ? records : 0);
  const reported = { costUsd, savedCostUsd:bucket.cacheSavingsUsd, unpricedCalls };
  // Mixed buckets do not separate priced and unpriced token counts by category.
  if (!Number.isSafeInteger(records) || records < 1 || unpricedCalls !== records ||
      (costSource != null && costSource !== 'unpriced') || (costUsd != null && costUsd !== 0)) return reported;

  const { uncachedInputTokens, cachedInputTokens, cacheCreationTokens, outputTokens } = totals;
  if (!Number.isSafeInteger(uncachedInputTokens) || uncachedInputTokens < 0) return reported;
  const price = resolvePricingAt(MODEL_PRICING[catalogId(model).toLowerCase()], atMs);
  if (!price) return reported;
  // Long-context tiers apply per prompt. An hour/day total cannot trigger one.
  const { input, cache, output, imageOutput } = price;
  const rate = records === 1 ? price : { input, cache, output, imageOutput };
  const usage = { usageStatus:'complete', inputTokens:uncachedInputTokens + cachedInputTokens,
    cachedInputTokens, cacheCreationTokens, outputTokens };
  const estimateRow = estimate(model, usage, atMs, records === 1, undefined, {price:rate});
  if (estimateRow.costUsd == null) return reported;
  return { costUsd:estimateRow.costUsd, savedCostUsd:estimateRow.savedCostUsd, unpricedCalls:0 };
}
