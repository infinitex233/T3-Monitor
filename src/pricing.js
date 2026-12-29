import { computeStepCost, resolveModelInfo, resolveStepPricing } from '../backend/model-pricing.mjs';
import { MODEL_PRICING } from '../backend/pricing-catalog.mjs';

export function identify(model, atMs, native) {
  const id = String(model || '').replace(/^auto\//i, '');
  const info = resolveModelInfo(native?.modelKey || id, undefined, native?.apiProvider,
    native?.modelDisplayName, native?.responseModel, atMs);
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
  return { costUsd, inCostUsd:step.inputTokens * rate.input / 1e6,
    cacheCostUsd:step.cacheReadTokens * rate.cache / 1e6, outCostUsd:step.outputTokens * rate.output / 1e6 };
}
