// One provider response can be referenced by multiple T3 attempts. Prefer a
// completed attempt, preserving the original chronological slot.
export function distinctTurns(turns, nativeKey, preferOnTie) {
  const result=[], seen=new Map();
  for (const turn of turns) {
    const key=nativeKey(turn);
    if (key && seen.has(key)) {
      const index=seen.get(key);
      const rank=t=>(t.status??t.state)==='completed'?2:(t.status??t.state)==='running'?1:0;
      const prior=result[index];
      if (rank(turn)>rank(prior) || (rank(turn)===rank(prior) && preferOnTie?.(turn,prior))) result[index]=turn;
      continue;
    }
    if (key) seen.set(key,result.length);
    result.push(turn);
  }
  return result;
}

// Scope correlation to this T3 thread. Only SHA-256 digests leave the collector.
export function turnMatchKeys(thread,provider,session,turn) {
  if (!turn) return [];
  const keys=[];
  if (session) keys.push(JSON.stringify([thread,'session',session,turn]));
  if (provider) keys.push(JSON.stringify([thread,'provider',provider,turn]));
  return keys;
}

// A provider thread can acquire its native session ID between attempts.
// Only fill a missing ID for matching if that provider has a unique session.
export function providerSessions(rows,sessionOf,providerOf=t=>t.providerThreadId) {
  const sessions=new Map();
  for (const row of rows) {
    const provider=providerOf(row),session=sessionOf(row);
    if (provider && session) sessions.set(provider,
      sessions.has(provider) && sessions.get(provider)!==session ? null : session);
  }
  return sessions;
}

// Billing and context counters have different scopes. Verify every available
// billing dimension before substituting native rows for a completed host turn.
export function reconciles(rows, usage) {
  if (!Array.isArray(rows) || !rows.length) return false;
  const totals = {inputTokens:0,outputTokens:0,cachedInputTokens:0,cacheCreationTokens:0,reasoningTokens:0};
  for (const r of rows) {
    if (!r || ![r.inputTokens,r.cacheReadTokens,r.outputTokens,r.cacheCreationTokens??0,r.thinkingTokens??0]
      .every(n=>Number.isSafeInteger(n) && n>=0)) return false;
    totals.inputTokens+=r.inputTokens+r.cacheReadTokens;
    totals.outputTokens+=r.outputTokens;
    totals.cachedInputTokens+=r.cacheReadTokens;
    totals.cacheCreationTokens+=r.cacheCreationTokens??0;
    totals.reasoningTokens+=r.thinkingTokens??0;
  }
  if (usage?.usageStatus!=='complete') return true;
  return Object.keys(totals).every(k=>usage[k]===totals[k] ||
    (usage[k]==null && k!=='inputTokens' && k!=='outputTokens'));
}
