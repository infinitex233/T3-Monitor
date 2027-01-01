// Input tokens are split into fresh and cached on each step. Keep a separate
// denominator for cache coverage so an unknown read never counts as a miss.
export function stepTotals() {
  return {
    calls:0, costUsd:0, unpricedCalls:0, savedCostUsd:0,
    inputTokens:0, cacheReadTokens:0, outputTokens:0, responseTokens:0, thinkingTokens:0, totalTokens:0,
    knownPromptTokens:0, unclassifiedInputTokens:0, missingCacheCalls:0,
  };
}

const tokens = ['outputTokens','responseTokens','thinkingTokens','savedCostUsd'];
const counters = Object.keys(stepTotals());
const count = n => Number.isFinite(n) && n >= 0 ? n : 0;

export function addStep(total, step) {
  total.calls++;
  for (const key of tokens) total[key] += count(step[key]);
  if (Number.isFinite(step.costUsd) && step.costUsd >= 0) total.costUsd += step.costUsd;
  else total.unpricedCalls++;
  const fresh=count(step.inputTokens), cached=count(step.cacheReadTokens);
  const unknown=step.cacheKnown === false;
  const prompt=unknown ? count(step.unclassifiedInputTokens ?? (fresh+cached)) : fresh+cached;
  total.totalTokens += prompt + count(step.outputTokens);
  if (unknown) {
    total.missingCacheCalls++;
    total.unclassifiedInputTokens += prompt;
  }
  else {
    total.inputTokens += fresh;
    total.cacheReadTokens += cached;
    total.knownPromptTokens += prompt;
  }
}

export function mergeStepTotals(total, agent) {
  for (const key of counters) total[key] += agent[key];
}

export function knownCachePct(total) {
  return total.knownPromptTokens > 0 ? total.cacheReadTokens * 100 / total.knownPromptTokens : null;
}
