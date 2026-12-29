// Compose one window only. An in-flight host snapshot can be newer than its
// local measurement. Never spread an old breakdown over a different prompt.
const valid = n => Number.isSafeInteger(n) && n>=0;
export function contextWindow(ctx, request) {
  const limitTokens=ctx?.maxTokens || request?.limitTokens;
  const parts=request?.contextBreakdown;
  if (request?.source==='agy' && parts?.totalTokens &&
      (ctx?.usedTokens==null || ctx.usedTokens===parts.totalTokens)) {
    const {totalTokens,...channels}=parts;
    const sum=Object.values(channels).reduce((n,v)=>n+v,0);
    if (sum<=totalTokens) return {...channels,totalTokens,limitTokens,unclassifiedTokens:totalTokens-sum};
  }
  const native=request?.source==='codex' ? request : null;
  const input=native && native.inputTokens+native.cacheReadTokens;
  const used=ctx?.usedTokens ?? (native ? input+native.outputTokens : null);
  const base={totalTokens:used,limitTokens};
  if (!valid(used)) return base;
  const matches=native && (ctx?.inputTokens==null || ctx.inputTokens===input) &&
    (ctx?.cachedInputTokens==null || ctx.cachedInputTokens===native.cacheReadTokens) &&
    (ctx?.outputTokens==null || ctx.outputTokens===native.outputTokens) &&
    (used===input+native.outputTokens || used===input);
  const prompt=ctx?.inputTokens ?? (matches ? input : undefined);
  if (!valid(prompt) || prompt>used) return {...base,unclassifiedTokens:used};
  const output=used-prompt;
  if (matches && parts && Object.values(parts).every(valid) &&
      Object.values(parts).reduce((n,v)=>n+v,0)===prompt) {
    return {...parts,...base,assistantTokens:output,source:'localEstimate'};
  }
  const cache=ctx?.cachedInputTokens ?? (matches ? native.cacheReadTokens : undefined);
  return {...base,assistantTokens:output,...(valid(cache) && cache<=prompt
    ? {cachedPromptTokens:cache,freshPromptTokens:prompt-cache} : {promptTokens:prompt})};
}
