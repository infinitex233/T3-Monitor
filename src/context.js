// Cache hits describe billing, not the contents of a prompt.
const valid = n => Number.isSafeInteger(n) && n>=0;
const inputOf = r => r.inputTokens+r.cacheReadTokens;
function classified(r) {
  const parts=r.contextBreakdown;
  if (!parts || !valid(r.inputTokens) || !valid(r.cacheReadTokens) || !valid(r.outputTokens)) return;
  const values=Object.values(parts);
  if (values.every(valid) && values.reduce((n,v)=>n+v,0)===inputOf(r)) return parts;
}

function matchesCounters(ctx,r) {
  return (ctx?.inputTokens==null || ctx.inputTokens===inputOf(r)) &&
    (ctx?.cachedInputTokens==null || ctx.cachedInputTokens===r.cacheReadTokens) &&
    (ctx?.outputTokens==null || ctx.outputTokens===r.outputTokens);
}

export function matchesWindow(ctx,r,used=ctx?.usedTokens) {
  if (!r || !valid(used) || !matchesCounters(ctx,r)) return false;
  const input=inputOf(r);
  return used===input || used===input+r.outputTokens;
}

export function contextWindow(ctx, records=[], syncing=false) {
  const request=records.at(-1);
  const hostLimit=valid(ctx?.maxTokens) && ctx.maxTokens>0 ? ctx.maxTokens : undefined;
  const limitTokens=hostLimit ?? request?.limitTokens;
  const parts=request?.contextBreakdown;
  if (request?.source==='agy' && parts?.totalTokens && matchesCounters(ctx,request)) {
    const {totalTokens,...channels}=parts;
    const sum=Object.values(channels).reduce((n,v)=>n+v,0);
    const used=ctx?.usedTokens ?? totalTokens;
    const input=inputOf(request);
    // A linked AGY prompt estimate can be smaller than the provider count.
    // Leave the entire difference unknown, including any current reply.
    const partial=request.contextMatched && request.isComplete && !request.isCompactionStep &&
      valid(input) && valid(request.outputTokens) && totalTokens<=input &&
      (used===input || used===input+request.outputTokens);
    if (valid(used) && valid(totalTokens) && Object.values(channels).every(valid) &&
        sum<=totalTokens && (used===totalTokens || partial))
      return {...channels,totalTokens:used,limitTokens,unclassifiedTokens:used-sum};
  }
  const native=request?.source==='codex' ? request : null;
  const used=ctx?.usedTokens ?? (native ? inputOf(native)+native.outputTokens : null);
  if (!valid(used)) return {totalTokens:used,limitTokens};

  // The collector can also be ahead. Search only this provider turn, and
  // don't identify an older prompt or a compaction by its total alone.
  const match=native && records.findLast(r=>r.source==='codex' &&
    (r===native || ctx?.inputTokens!=null) &&
    matchesWindow(ctx,r,used));
  const base={totalTokens:used,limitTokens:native ? hostLimit ?? match?.limitTokens : limitTokens};
  const exact=match && classified(match);
  if (exact) return {...exact,...base,assistantTokens:used-inputOf(match),source:'localEstimate'};

  const prompt=ctx?.inputTokens;
  if (!valid(prompt) || prompt>used) return {...base,unclassifiedTokens:used};
  const assistantTokens=used-prompt;
  // Retain the last measured input buckets without rescaling them. The
  // previous reply is no longer the current reply; any growth in the prompt
  // stays pending until its own local breakdown arrives.
  if (syncing && native && !match && prompt>=inputOf(native)+native.outputTokens &&
      prompt>inputOf(native) && (ctx.outputTokens==null || ctx.outputTokens===assistantTokens)) {
    const previous=classified(native);
    if (previous) return {...previous,...base,assistantTokens,
      pendingTokens:prompt-inputOf(native),source:'localEstimate'};
  }
  return {...base,assistantTokens,unclassifiedTokens:prompt};
}
