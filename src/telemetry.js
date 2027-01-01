import { speedMetric, summarizeSpeed, summarizeTtft, MEASUREMENT_VERSION } from '../trajectory-metrics.mjs';
import { reconciles, distinctTurns, providerSessions } from '../shared/reconcile.mjs';
import { modelParts, requestNames, runEffort } from '../shared/model-identity.mjs';
import { contextWindow, matchesWindow } from './context.js';
import { estimate, identify, priceUsageBucket } from './pricing.js';
import { stepTotals, addStep, mergeStepTotals, knownCachePct } from './core/stepTotals.js';

// T3 provider turns and context snapshots have different scopes. A context
// snapshot describes a single prompt and must never enter the usage ledger.
const count = n => Number.isFinite(n) && n >= 0 ? n : 0;
const pct = (n, d) => d > 0 && Number.isFinite(n) ? Math.min(100, n * 100 / d) : null;
export function time(value) {
  const ms = value?.epochMilliseconds ?? value?.epochMillis ?? value;
  return typeof ms === 'number' ? ms : Date.parse(ms) || 0;
}

function split(input, cached, output, reasoning) {
  const cacheReadTokens = Math.min(input, count(cached));
  const thinkingTokens = Math.min(output, count(reasoning));
  return {
    inputTokens: input - cacheReadTokens, cacheReadTokens, outputTokens: output,
    responseTokens: output - thinkingTokens, thinkingTokens, totalTokens: input + output,
  };
}
const empty = () => ({ ...split(0, 0, 0, 0), calls: 0, costUsd: 0, savedCostUsd: 0, unpricedCalls: 0 });
const fields = Object.keys(empty());
function add(target, row) {
  for (const key of fields) target[key] += count(row[key]);
  target.cacheHitPct = pct(target.cacheReadTokens, target.cacheReadTokens + target.inputTokens);
  return target;
}
function activity(thread, projection, start, waitingApproval = !!(thread?.pendingRuntimeRequest || thread?.pendingApprovalCount)) {
  const item = projection?.turnItems?.findLast(i=>['running','in_progress','pending'].includes(i.status));
  const key = {command_execution:'run_command',dynamic_tool:'tool_call',file_change:'edit_file',
    web_search:'search_web',reasoning:'thinking',assistant_message:'responding',subagent:'waiting_subagent',
    file_search:'find_file',context_compaction:'compacting'}[item?.type];
  const status = thread?.activityRunStatus || thread?.status;
  const actionKey = thread?.pendingUserInputCount ? 'ask_question' : status==='waiting' ? 'waiting'
    : key || (status==='starting' ? 'starting' : 'running');
  return {phase:actionKey,actionKey,waitingApproval,startedAtMs:start,
    detail:thread?.modelSelection?.model,signature:actionKey+':'+start};
}

function preferFinalBill(next,prior) {
  const complete=t=>t.turnTokenUsage?.usageStatus==='complete';
  if (complete(next)!==complete(prior)) return complete(next);
  const newer=time(next.startedAt)-time(prior.startedAt) ||
    time(next.completedAt)-time(prior.completedAt);
  if (newer) return newer>0;
  if (!!next.live!==!!prior.live) return !!next.live;
  // Host turns without timestamps retain projection order. In a local group
  // the collector has already placed its chosen bill first.
  return !next.ledgerId;
}

export function validTurns(p, agent, coverage) {
  const rolled = new Set(p?.runs?.filter(r => r.status === 'rolled_back').map(r => r.id));
  const runs = new Map(p?.attempts?.map(a => [a.id, a.runId]));
  const linked = agent?.excludedTasks && new Map(p?.runs?.map(r=>[r.id,r]));
  const seen = new Set();
  const sessions=providerSessions(Array.isArray(p?.providerThreads) ? p.providerThreads : [],
    t=>t.nativeThreadRef?.nativeId,t=>t.id);
  const turns=(p?.providerTurns || []).filter(turn=>{
    const runId=runs.get(turn.runAttemptId) ?? turn.runId;
    if (seen.has(turn.id)) return false;
    if (turn.promptDropped || rolled.has(runId) || turn.turnTokenUsage?.localCommand) {
      coverage?.removed.add(turn.ledgerId ?? turn.id);
      return false;
    }
    if (linked) {
      const run=linked.get(runId);
      const taskId=run?.delegatedTaskId ?? turn.delegatedTaskId;
      if (!taskId && (run?.ordinal ?? turn.runOrdinal)!==1) {
        // A legacy snapshot cannot tell which of several delegations owns it.
        if (coverage) coverage.uncertain=true;
        return false;
      }
      if (taskId ? agent.excludedTasks.has(taskId) : agent.initialTaskRolledBack) {
        coverage?.removed.add(turn.ledgerId ?? turn.id);
        return false;
      }
    }
    seen.add(turn.id);
    return true;
  });
  // Filter each attempt by its own run before folding retries. A rolled-back
  // attempt cannot remove the indexed request count of a surviving sibling.
  const winners=distinctTurns(turns,t=>t.ledgerId ?? t.id,preferFinalBill);
  if (coverage?.removed.size) for (const t of winners) coverage.removed.delete(t.ledgerId ?? t.id);
  const inferred=providerSessions(winners,t=>t.nativeThreadRef?.nativeId);
  return distinctTurns(winners,t=>{
    const session=t.nativeThreadRef?.nativeId || sessions.get(t.providerThreadId) || inferred.get(t.providerThreadId);
    const turn=t.nativeTurnRef?.nativeId;
    return (session || t.providerThreadId) && turn &&
      JSON.stringify([session?'session':'provider',session || t.providerThreadId,turn]);
  },preferFinalBill);
}

// The host can page in only a suffix. Join by T3 turn ID before applying the
// host's exclusions so a stale local row cannot resurrect a discarded turn.
function mergedProjection(id,host,local) {
  if (!local?.length) return host;
  const thread={id,activeProviderThreadId:local[0].activeProviderThreadId,...host?.thread};
  const coldResetAt=thread.activeProviderThreadId===local[0].activeProviderThreadId
    ? local[0].contextResetAt : undefined;
  if (!host) return {thread,providerTurns:local,coldResetAt};
  const rollback=host.runs?.some(r=>r.status==='rolled_back');
  const known=new Map(local.map(t=>[t.id,t]));
  const merged=new Map();
  const aliases=new Map();
  for (const t of local) {
    for (const alias of t.duplicateIds || []) aliases.set(alias,t.id);
    // Older snapshots lack run identity. Never guess across a rollback.
    if (!rollback || t.runId || host.attempts?.some(a=>a.id===t.runAttemptId)) {
      merged.set(t.id,t);
    }
  }
  // A provider-only match can be disproved when both native sessions appear
  // on the same page. Resolve the owner first, independent of projection order,
  // before an alias can inherit its counters, records or rollback identity.
  const live=host.providerTurns || [];
  const sessions=providerSessions(Array.isArray(host.providerThreads) ? host.providerThreads : [],
    t=>t.nativeThreadRef?.nativeId,t=>t.id);
  const sessionOf=t=>t.nativeThreadRef?.nativeId || host.ledgerSessions?.get(t.id) ||
    sessions.get(t.providerThreadId ?? known.get(t.id)?.providerThreadId);
  const groupOf=t=>known.get(t.id)?.ledgerId ?? t.ledgerId ?? aliases.get(t.id) ?? t.id;
  const owners=new Map(host.ledgerSessions);
  for (const t of live) {
    const group=groupOf(t),session=sessionOf(t);
    if (session && (group===t.id || !owners.has(group))) owners.set(group,session);
  }
  for (const t of local) {
    if (!t.ledgerId || !merged.has(t.id)) continue;
    const session=host.ledgerSessions?.get(t.id),owner=owners.get(t.ledgerId);
    if (session && owner && session!==owner) merged.set(t.id,{...t,ledgerId:undefined});
  }
  for (const t of live) {
    const group=groupOf(t),session=sessionOf(t);
    const conflict=session && owners.get(group)!==session;
    const ledgerId=!conflict && group!==t.id ? group : undefined;
    const prior=known.get(t.id) ?? known.get(ledgerId);
    if (!prior) { merged.set(t.id,conflict ? {...t,ledgerId:undefined} : t);continue; }
    // Aliases share billing evidence but not attempt ownership or rollback state.
    const base=prior.id!==t.id ? {ledgerId,model:prior.model,status:prior.status,startedAt:prior.startedAt,
      providerThreadId:prior.providerThreadId,providerContext:prior.providerContext} : prior;
    let usage=t.turnTokenUsage ?? prior.turnTokenUsage;
    if (prior.turnTokenUsage?.multiModel && !usage?.models?.length) usage={...usage,multiModel:true};
    merged.set(t.id,{...base,...t,ledgerId,live:true,tokenUsage:t.tokenUsage ?? prior.tokenUsage,turnTokenUsage:usage});
  }
  return {...host,thread,coldResetAt,providerTurns:[...merged.values()].sort((a,b)=>time(a.startedAt)-time(b.startedAt))};
}

// Only retire a live subscription when the collector can reproduce the host's
// final accounting, including removals. A matching number of turns is insufficient.
export function childSnapshotReady(host,local,agent) {
  if (host?.retryPending || !local?.length || local.some(t=>!t.ledgerId && t.status==='running')) return false;
  if (agent?.excludedTasks && local.some(t=>!t.delegatedTaskId && t.runOrdinal!==1)) return false;
  if (!host) return true;
  if (host.thread?.activeProviderThreadId && host.thread.activeProviderThreadId!==local[0].activeProviderThreadId) return false;
  const turns=validTurns(mergedProjection(host.thread.id,host,local),agent);
  const coldTurns=validTurns({providerTurns:local},agent);
  const byId=new Map(coldTurns.map(t=>[t.ledgerId ?? t.id,t]));
  if (turns.length!==byId.size) return false;
  const active=host.thread?.activeProviderThreadId;
  const resetAt=compactionTime(host,active ?? local[0].activeProviderThreadId);
  if (resetAt!=null && resetAt!==local[0].contextResetAt) return false;
  const usage=active && host.providerThreads?.find?.(t=>t.id===active)?.contextUsage;
  const dimensions=['usedTokens','maxTokens','inputTokens','cachedInputTokens','outputTokens'];
  if (usage?.usedTokens!=null) {
    const cold=coldTurns.findLast(t=>t.providerThreadId===active)?.providerContext;
    if (dimensions.some(k=>usage[k]!=null && usage[k]!==cold?.[k])) return false;
  }
  const runs=new Map(host.runs?.map(r=>[r.id,r.modelSelection]));
  const attempts=new Map(host.attempts?.map(a=>[a.id,a.runId]));
  return turns.every(t=>{
    const cold=byId.get(t.ledgerId ?? t.id);
    if (!cold || (t.status && cold.status!==t.status)) return false;
    const models=t.turnTokenUsage?.models;
    const model=t.turnTokenUsage?.multiModel || models?.length>1 ? '—' : t.model || models?.[0];
    const selected=runs.get(attempts.get(t.runAttemptId) ?? t.runId);
    const effort=runEffort(selected);
    if ((model && cold.model!==model) || (selected?.model && selected.model!==cold.selectedModel) ||
        (effort && effort!==cold.effort) || (t.providerThreadId && t.providerThreadId!==cold.providerThreadId)) return false;
    if (dimensions.some(k=>t.tokenUsage?.[k]!=null && cold.tokenUsage?.[k]!==t.tokenUsage[k])) return false;
    if (t.turnTokenUsage?.usageStatus!=='complete') return true;
    return ['usageStatus','inputTokens','outputTokens','cachedInputTokens','reasoningTokens','cacheCreationTokens']
      .every(k=>t.turnTokenUsage[k]==null || t.turnTokenUsage[k]===cold.turnTokenUsage?.[k]);
  });
}

// Provider arrays are immutable snapshots. Keep unchanged historical rows across
// live projection updates, but always recheck the final turn counters first.
const memo = new WeakMap();
const forSpeed = r => r.decodeStartSec==null ? r :
  {...r,nativeTtftSec:r.decodeStartSec,outputTokens:r.decodeTokens??r.outputTokens};
function requestSteps(turn, records, cascadeId, model, selection) {
  const usage=turn.turnTokenUsage;
  const selectedModel=selection?.model ?? turn.selectedModel, selectedEffort=runEffort(selection) || turn.effort;
  const running = turn.status==='running';
  // Reject stale/incomplete local files when T3 has final counters.
  const detailed = reconciles(records,usage);
  const cached = detailed && memo.get(records);
  if (cached && cached.turn === turn.id && cached.cascadeId === cascadeId &&
      cached.status === turn.status && cached.model === model &&
      cached.selectedModel === selectedModel && cached.selectedEffort === selectedEffort) return cached.rows;
  const rows = (detailed ? records : [null]).map(native=>{
    const u = native ? {inputTokens:native.inputTokens+native.cacheReadTokens,cachedInputTokens:native.cacheReadTokens,
      cacheCreationTokens:native.cacheCreationTokens, outputTokens:native.outputTokens,
      reasoningTokens:native.thinkingTokens, usageStatus:native.isComplete?'complete':'partial'} : usage;
    const start = native?.createdAtMs || time(turn.startedAt);
    const end = native ? start+Math.round((native.totalDurationSec??0)*1000) : time(turn.completedAt);
    const input = count(u?.inputTokens);
    const cacheKnown=Number.isSafeInteger(u?.inputTokens) && u.inputTokens>=0 &&
      ((input===0 && u.cachedInputTokens==null) || (Number.isSafeInteger(u.cachedInputTokens) &&
        u.cachedInputTokens>=0 && u.cachedInputTokens<=input));
    const tokens = split(input,cacheKnown ? u.cachedInputTokens : 0,count(u?.outputTokens),u?.reasoningTokens);
    if (!cacheKnown) {
      // Keep the prompt total without assigning it to either billing category.
      tokens.unclassifiedInputTokens=input;
      tokens.inputTokens=tokens.cacheReadTokens=null;
    }
    const raw = native?.responseModel || native?.modelKey || model;
    const identity = identify(raw,start,native?.source==='agy' ? native : undefined);
    const labels = requestNames(identity,native,model,selectedModel,selectedEffort);
    const metric = native && speedMetric(forSpeed(native));
    const ttft = native?.ttftSource==='unavailable' ? null : native?.nativeTtftSec;
    const ttftSec = native?.measurementVersion===MEASUREMENT_VERSION && native.isComplete &&
      Number.isFinite(ttft) && ttft>=0 && ttft<=native.totalDurationSec+0.01 ? ttft : null;
    return {...tokens,...labels,cascadeId,turnId:turn.id,createdAtMs:start,completedAtMs:end,
      isRunning:!native && running,isComplete:native?.isComplete ?? !!end,
      usageKnown:u?.usageStatus==='complete',status:turn.status,
      speedSampleEligible:metric?.eligible===true,isCompactionStep:!!native?.isCompactionStep,
      isImageGenStep:!!native?.isImageGenStep,
      granularity:native?'request':'turn',contextTokens:native?input:turn.tokenUsage?.usedTokens ?? null,
      ...estimate(raw,u,start,!!native,undefined,identity),
      ttftSec,nativeTtftSec:ttftSec,ttftSource:native?.ttftSource,
      totalDurationSec:native?.totalDurationSec ?? (start && end>start ? (end-start)/1000 : null),
      tokPerSec:metric?.value ?? null,selectedSpeedReason:metric?.reason || (!metric ? 'missing_ttft' : null),
      cacheKnown,cacheHitPct:cacheKnown ? pct(u?.cachedInputTokens,input) : null,agentId:'main',isMain:true};
  });
  if (detailed) memo.set(records, {turn:turn.id,cascadeId,status:turn.status,model,selectedModel,selectedEffort,rows});
  return rows;
}

function compactionTime(projection,providerThreadId) {
  const compacted=projection.turnItems?.findLast(entry=>{
    const item=entry.item ?? entry;
    return (item.type==='compaction' || item.type==='context_compaction') && item.status==='completed' &&
      (!item.providerThreadId || !providerThreadId || item.providerThreadId===providerThreadId);
  });
  const item=compacted?.item ?? compacted;
  return item ? time(item.completedAt ?? item.updatedAt) : undefined;
}

function contextRecords(projection, turn, records) {
  if (!records?.length) return [];
  const reset=records.findLastIndex(r=>r.contextReset || r.isCompactionStep);
  if (reset>=0) records=records.slice(reset+1);
  if (!records.length) return [];
  const host=compactionTime(projection,turn.providerThreadId),cold=projection.coldResetAt;
  if (host==null && cold==null) return records;
  const resetAt=host===0 || cold===0 ? 0 : Math.max(host ?? 0,cold ?? 0);
  if (!resetAt) return [];
  return records[0].createdAtMs>=resetAt ? records : records.filter(r=>r.createdAtMs>=resetAt);
}

// A missing page blocks the summary. Missing fields on loaded steps only
// affect their own metric. Keep partial values distinct from exact totals.
function sessionMetrics(total,samples,incomplete) {
  const eligible=incomplete ? [] : samples;
  const cacheMissing=total.missingCacheCalls>0;
  const cacheHitPct=knownCachePct(total);
  const speedSummary=summarizeSpeed(eligible.map(forSpeed));
  const ttftSummary=summarizeTtft(eligible.filter(s=>s.ttftSource!=='unavailable'));
  return {
    incomplete,cacheMissing,cacheHitPct,speedSummary,avgTokPerSec:speedSummary.avgTokPerSec,ttftSummary,
    sessionCostUsd:!incomplete && total.calls && !total.unpricedCalls ? total.costUsd : null,
    partialCostUsd:!incomplete && total.unpricedCalls && total.calls>total.unpricedCalls ? total.costUsd : null,
    sessionUnpricedCalls:total.unpricedCalls,
    sessionCacheHitPct:!incomplete && !cacheMissing ? cacheHitPct : null,
    partialCacheHitPct:!incomplete && cacheMissing ? cacheHitPct : null,
  };
}

function agentConversation({thread,threadId,projection,context,requests={},directory,historyPending=false}, now, agent, familySamples) {
  const cascadeId=thread?.id || threadId || '';
  const host=projection?.thread?.id===cascadeId ? projection : null;
  historyPending ||= !!host?.retryPending;
  const p=mergedProjection(cascadeId,host,requests.$turns);
  const coverage={removed:new Set(),uncertain:false};
  const turns=validTurns(p,agent,coverage);
  const history=requests.$history;
  const before=history?.[0]?.beforeTurn;
  if (p && history?.length && (before ? before===(turns[0]?.ledgerId ?? turns[0]?.id) : !turns.length))
    turns.unshift({id:'$history',status:'completed',providerThreadId:history[0].historyProviderId});
  const steps=[],samples=[];
  const selections=new Map(p?.runs?.map(r=>[r.id,r.modelSelection]));
  const byAttempt=new Map(p?.attempts?.map(a=>[a.id,selections.get(a.runId)]));
  let contextTurn, measuredTurn, reconciled, folded=0;
  for (const turn of turns) {
    const models=turn.turnTokenUsage?.models;
    const model=turn.turnTokenUsage?.multiModel || models?.length>1 ? '—' : turn.model || models?.[0] || '—';
    const records=requests[turn.ledgerId ?? turn.id];
    const rows=requestSteps(turn,records,cascadeId,model,byAttempt.get(turn.runAttemptId));
    if (!p.thread.activeProviderThreadId || turn.providerThreadId===p.thread.activeProviderThreadId) {
      if (turn.providerThreadId!==contextTurn?.providerThreadId) measuredTurn=undefined;
      contextTurn=turn;
      reconciled=rows[0].granularity==='request';
      if (turn.tokenUsage?.usedTokens!=null) measuredTurn=turn;
    }
    if (rows[0].granularity==='request') samples.push(...records);
    else if (records?.length>1) folded+=records.length-1;
    for (const row of rows) steps.push({...row,stepIndex:steps.length+1,
      agentId:agent?.agentId || 'main',agentCascadeId:cascadeId,agentIndex:agent?.index || 0,
      agentKind:agent?'subagent':'main',agentOrdinal:agent?.index || 0,isMain:!agent,isSubagent:!!agent});
  }
  steps.sort((a,b)=>b.createdAtMs-a.createdAtMs || b.stepIndex-a.stepIndex);
  const last=steps[0], total=stepTotals();
  for (const step of steps) addStep(total,step);
  if (familySamples) for (const sample of samples) familySamples.push(sample);
  const isRunning=agent?.isRunning ?? !!(thread?.isRunning || ['preparing','starting','running','waiting'].includes(thread?.activityRunStatus || thread?.status) ||
    turns.some(t=>t.status==='running') || thread?.latestRun?.status==='running');
  const lastContext=measuredTurn?.tokenUsage;
  // Selected threads and children don't receive ChatView's context prop.
  // A provider snapshot may lag a measured turn, so prefer the latter.
  const activeId=p?.thread?.activeProviderThreadId;
  const providerContext=activeId && contextTurn && !coverage.removed.size && !coverage.uncertain
    ? p.providerThreads?.find?.(t=>t.id===activeId)?.contextUsage ?? contextTurn.providerContext : null;
  const latestVerified=measuredTurn && measuredTurn!==contextTurn && contextTurn.status==='completed' &&
    reconciled && providerContext?.usedTokens!=null &&
    matchesWindow(providerContext,contextRecords(p,contextTurn,requests[contextTurn.ledgerId ?? contextTurn.id]).at(-1));
  const fallback=latestVerified ? providerContext : lastContext ?? providerContext;
  let ctx=p ? context : null;
  if (fallback && (ctx?.usedTokens==null || ctx.usedTokens===fallback.usedTokens))
    ctx={...fallback,...ctx,usedTokens:fallback.usedTokens};
  // A newly opened turn may still show the preceding turn's exact window.
  // Never borrow a breakdown from another provider or from the billing sort.
  const owner=measuredTurn && ctx?.usedTokens===lastContext.usedTokens &&
    !(latestVerified && ctx.usedTokens===providerContext.usedTokens)
    ? measuredTurn : contextTurn;
  const records=owner && (reconciled || ctx?.usedTokens!=null)
    ? contextRecords(p,owner,requests[owner.ledgerId ?? owner.id]) : [];
  // The final host counters may arrive one tick before the last local row.
  const syncing=owner && owner===contextTurn && (owner.status==='running' ||
    (!reconciled && owner.turnTokenUsage?.usageStatus==='complete' &&
      records.reduce((sum,r)=>sum+r.inputTokens+r.cacheReadTokens,0)<owner.turnTokenUsage.inputTokens));
  const window=contextWindow(ctx,records,syncing);
  const used=window.totalTokens,max=window.limitTokens;
  // The index counts native requests. A reconciled turn fallback replaces
  // several requests with one row, without creating a gap in the history.
  const indexed=agent?.stepCount ?? directory?.get(cascadeId)?.stepCount ?? thread?.stepCount;
  let expected=(indexed ?? 0)-folded;
  const coldIds=coverage.removed.size && requests.$turns && new Set(requests.$turns.map(t=>t.id));
  for (const id of coverage.removed) {
    if (coldIds?.has(id) || requests[id]?.length) expected-=requests[id]?.length || 1;
    else if (agent?.excludedTasks && !coldIds && expected>steps.length) {
      // Without a local ledger, a removed turn's request count is unknown.
      coverage.uncertain=true;
    }
  }
  const incomplete=historyPending || coverage.uncertain || expected>steps.length;
  const stepCount=coverage.uncertain ? steps.length || undefined :
    expected>steps.length ? expected : p && (steps.length || !p.messages?.length) ? steps.length : thread?.stepCount;
  const recent=steps.find(s=>s.tokPerSec && s.modelUpstream===last.modelUpstream &&
    s.turnId===last.turnId && now>=s.completedAtMs && now-s.completedAtMs<=120000);
  return {
    ...total,cascadeId,title:thread?.title || p?.thread.title || 'T3 Code',
    agentId:agent?.agentId || 'main',index:agent?.index || 0,agentKind:agent?'subagent':'main',
    isMain:!agent,isRunning,isMainRunning:!agent && isRunning,loading:!!cascadeId && !p,
    model:last?.modelLabel || thread?.modelSelection?.model,
    modelSelection:thread?.modelSelection ?? host?.thread?.modelSelection ?? directory?.get(cascadeId)?.modelSelection,
    activeBaseModelShort:last?.modelSummary.modelShort,
    activeBaseModelLabel:last?.modelSummary.modelLabel,
    activeModelUpstream:last?.modelUpstream,
    historyPending,stepCount,
    recentSteps:steps,latestTokPerSec:isRunning && recent!==last ? null : last?.tokPerSec ?? null,
    lastKnownTokPerSec:isRunning ? recent?.tokPerSec ?? null : null,
    latestTtftSec:last?.ttftSec ?? null,
    ...sessionMetrics(total,samples,incomplete),
    latestSpeedReason:last?.selectedSpeedReason,
    latestStepCostUsd:last?.costUsd ?? null,hasReportedUsage:steps.some(s=>s.usageKnown || s.totalTokens>0),
    latestCacheHitPct:last?.cacheHitPct ?? pct(ctx?.cachedInputTokens,ctx?.inputTokens),
    latestPromptTokens:ctx?.inputTokens ?? (last?.granularity==='request'?last.inputTokens+last.cacheReadTokens:null),
    context:window,contextUsedPct:used==null?null:pct(used,max),
    mainActivity:isRunning ? activity(thread,p,
      Math.max(time(turns.at(-1)?.startedAt),agent?.startedAtMs || 0),
      agent?.liveActivity?.waitingApproval) : null,
  };
}

// Closed children have immutable numeric snapshots. Reuse their rows during
// main-stream updates, invalidating on a new snapshot or a changed badge.
const completedChildren=new WeakMap();
function childConversation(child, now, samples) {
  const {cascadeId,requests,projection,thread,historyPending,...meta}=child;
  const cacheable=!historyPending && !child.isRunning && !projection && !child.excludedTasks && requests?.$turns?.length;
  let saved=cacheable && completedChildren.get(requests);
  if (!saved || saved.unit.cascadeId!==cascadeId || saved.unit.index!==child.index || saved.expected!==child.stepCount) {
    const rows=[];
    const unit=agentConversation({threadId:cascadeId,thread,projection,requests,historyPending},now,child,rows);
    saved={unit,rows,expected:child.stepCount};
    if (cacheable) completedChildren.set(requests,saved);
  }
  for (const sample of saved.rows) samples.push(sample);
  const {unit}=saved;
  return {...unit,...meta,title:thread?.title || unit.title,liveActivity:unit.mainActivity,
    modelSelection:meta.modelSelection ?? unit.modelSelection,
    stepCount:unit.incomplete ? unit.stepCount : unit.stepCount ?? child.stepCount};
}

export function conversation(snapshot, now=Date.now()) {
  const id=snapshot.thread?.id || snapshot.threadId;
  const p=snapshot.projection?.thread?.id===id ? snapshot.projection : null;
  const children=snapshot.children ?? subagentRows(p,snapshot.directory,id);
  const samples=children.length ? [] : null;
  const main=agentConversation(snapshot,now,null,samples);
  if (p?.subagents?.length && p.runs?.some(r=>r.status==='rolled_back')) {
    const rolled=new Set(p.runs.filter(r=>r.status==='rolled_back').map(r=>r.id));
    main.rolledChildren=new Set(p.subagents.filter(t=>rolled.has(t.runId) && !t.remoteChild)
      .map(t=>t.childThreadId).filter(Boolean));
  }
  if (!children.length) return {...main,subagents:[],subagentCount:0,
    runningSubagentCount:snapshot.thread?.runningSubagentCount || 0};
  const subagents=children.map(child=>childConversation(child,now,samples));
  const agents=[main,...subagents];
  const total=stepTotals();
  for (const unit of agents) mergeStepTotals(total,unit);
  const running=subagents.filter(a=>a.isRunning);
  const latest=list=>list.reduce((a,b)=>(b.recentSteps[0]?.createdAtMs || b.startedAtMs || 0)>
    (a.recentSteps[0]?.createdAtMs || a.startedAtMs || 0)?b:a);
  const active=latest(main.isRunning ? [main,...running] : running.length ? running : agents);
  const stepCount=agents.reduce((n,a)=>n+(a.stepCount || 0),0);
  const incomplete=agents.some(a=>a.incomplete || a.loading || a.stepCount>a.recentSteps.length);
  const aggregated={
    ...total,cascadeId:id,agentId:'all',agentKind:'all',stepCount,isRunning:main.isRunning || running.length>0,
    historyPending:agents.some(a=>a.historyPending),
    activeAgentId:active.agentId,activeAgentKind:active.agentKind,activeAgentOrdinal:active.index,
    activeBaseModelLabel:active.activeBaseModelLabel,activeBaseModelShort:active.activeBaseModelShort,
    activeModelUpstream:active.activeModelUpstream,context:active.context,
    latestTokPerSec:active.latestTokPerSec,lastKnownTokPerSec:active.lastKnownTokPerSec,
    latestTtftSec:active.latestTtftSec,latestSpeedReason:active.latestSpeedReason,
    latestStepCostUsd:active.latestStepCostUsd,latestPromptTokens:active.latestPromptTokens,
    latestCacheHitPct:active.latestCacheHitPct,hasReportedUsage:agents.some(a=>a.hasReportedUsage),
    ...sessionMetrics(total,samples,incomplete),
  };
  return {...main,agents,aggregated,subagents,hasSubagents:true,subagentCount:subagents.length,
    runningSubagentCount:running.length,totalStepCount:stepCount,totalStepsAllAgents:stepCount,
    isRunning:aggregated.isRunning};
}

const hour = 3600000;
const pad = n => String(n).padStart(2, '0');
function day(ms) {
  const d = new Date(ms);
  return [d.getFullYear(), pad(d.getMonth()+1), pad(d.getDate())].join('-');
}

export function usageRequest({selectedTimeRange: key, customStartMs, customEndMs}, now = Date.now()) {
  const start = new Date(now);
  start.setHours(0,0,0,0);
  if (['7d','14d','30d'].includes(key)) start.setDate(start.getDate() - parseInt(key) + 1);
  if (key === 'all') start.setFullYear(2020, 0, 1);
  const startMs = key === 'custom' ? customStartMs : key === '24h' ? now - 24 * hour : +start;
  const endMs = key === 'custom' ? customEndMs : now;
  const common={timeZone:Intl.DateTimeFormat().resolvedOptions().timeZone,maxStaleMs:30000};
  const hourly=(a,b)=>({...common,resolution:'hour',sinceDay:day(a),untilDay:day(b),
    sinceTime:new Date(a).toISOString(),untilTime:new Date(b).toISOString()});
  const daily=(a,b)=>({...common,resolution:'day',sinceDay:day(a),untilDay:day(b)});
  const range={key,startMs,endMs};
  if (endMs>startMs && endMs-startMs<=24*hour) {
    const input=hourly(startMs,endMs);
    return {range,input,inputs:[input]};
  }
  const input=daily(startMs,key==='custom'?endMs-1:endMs);
  if (key!=='custom') return {range,input,inputs:[input]};
  // Daily queries ignore time-of-day. Query only whole calendar days in the
  // middle, plus the two disjoint edges. A DST fallback day may exceed 24 h.
  const inputs=[];
  const edge=(a,b)=>{
    while (a<b) {
      const next=Math.min(a+24*hour,b);
      inputs.push(hourly(a,next));
      a=next;
    }
  };
  const first=new Date(startMs),last=new Date(endMs);
  first.setHours(0,0,0,0);
  if (+first<startMs) first.setDate(first.getDate()+1);
  last.setHours(0,0,0,0);
  edge(startMs,Math.min(+first,endMs));
  if (+first<+last) inputs.push(daily(+first,+last-1));
  edge(Math.max(+first,+last),endMs);
  return {range,input,inputs};
}

export function combineUsage(results) {
  // A single restricted segment invalidates the entire visible/exportable range.
  const denied=results.find(r=>r.data?.accessRequests?.length);
  if (denied) return {data:{buckets:[],accessRequests:denied.data.accessRequests}};
  if (!results.length || results.some(r=>r.error)) return {error:true};
  if (results.some(r=>!r.data || r.isPending)) return {isPending:true};
  return {data:{buckets:results.flatMap(r=>r.data.buckets || []),
    accessRequests:results.flatMap(r=>r.data.accessRequests || [])}};
}

function collect(map, name, row) {
  if (!map.has(name)) map.set(name, { ...empty(), name, label: name, shortName: name, upstreamName: name });
  return add(map.get(name), row);
}

export function aggregate(summary, request) {
  const selectedRange = { ...request.range };
  const hourly = request.input.resolution === 'hour';
  const models = new Map(), sources = new Map(), slots = new Map();
  const account = empty();
  for (const b of summary.buckets) {
    const ms = Date.parse(hourly && b.hourStart || b.day + 'T00:00:00');
    if (!Number.isFinite(ms)) continue;
    const t = b.totals;
    const input = count(t.uncachedInputTokens) + count(t.cachedInputTokens) + count(t.cacheCreationTokens);
    const row = { ...split(input, t.cachedInputTokens, count(t.outputTokens), t.reasoningTokens),
      calls: b.records, ...priceUsageBucket(b, time(b.hourStart) || ms) };
    const slot = slots.get(ms) || {...empty(), byModel: new Map()};
    slots.set(ms, slot);
    add(slot, row);
    add(account, row);
    const {name} = modelParts(b.model);
    const model = collect(models, name, row);
    model.usageName = name;
    // Keep the original provider/route breakdown only for the ranking tooltip.
    const routes = (model.routes ??= new Map());
    const key = JSON.stringify([b.provider,b.model]);
    if (!routes.has(key)) routes.set(key,{...empty(),provider:b.provider,id:b.model});
    add(routes.get(key),row);
    collect(sources, b.provider, row);
    collect(slot.byModel, name, row).usageName = name;
  }
  if (selectedRange.key === 'all') selectedRange.startMs = Math.min(selectedRange.endMs, ...slots.keys());
  const cursor = new Date(selectedRange.startMs);
  // T3 anchors hourStart to the exact sinceTime, including milliseconds.
  // Hourly queries exclude untilTime, while daily queries include untilDay.
  if (!hourly) cursor.setHours(0,0,0,0);
  const trendSeries = [];
  const custom=selectedRange.key==='custom';
  while ((hourly || custom ? +cursor < selectedRange.endMs : +cursor <= selectedRange.endMs) && trendSeries.length < 10000) {
    const startMs = +cursor;
    const {byModel, ...slot} = slots.get(startMs) || empty();
    const label = hourly ? pad(cursor.getHours()) + ':' + pad(cursor.getMinutes()) : (cursor.getMonth()+1) + '/' + pad(cursor.getDate());
    if (hourly) cursor.setTime(Math.min(startMs + hour, selectedRange.endMs));
    else cursor.setDate(cursor.getDate() + 1);
    trendSeries.push({ ...slot, index: trendSeries.length, startMs:custom?Math.max(startMs,selectedRange.startMs):startMs,
      endMs:custom?Math.min(+cursor,selectedRange.endMs):+cursor,label,
      fullLabel: day(startMs) + (hourly ? ' ' + label : ''), granularity: hourly ? 'hour' : 'day',
      tokens: slot.totalTokens, models: byModel ? [...byModel.values()] : [] });
  }
  return {
    consumption: { selectedRange, account, trendSeries, sourcesBreakdown: [...sources.values()],
      trendStartMs: trendSeries[0]?.startMs, trendEndMs: trendSeries.at(-1)?.endMs },
    modelBreakdown: [...models.values()].map(m=>({...m,routes:[...m.routes.values()]})),
  };
}

// Reusing a reviewer creates another task on the same child thread. Preserve
// its original ordinal and use the latest task only for status and title.
export function subagentRows(projection,directory,parent=projection?.thread?.id) {
  const tasks=new Map(),rolled=new Set(projection?.runs?.filter(r=>r.status==='rolled_back').map(r=>r.id));
  const excluded=new Map(),first=new Map();
  for (const task of projection?.subagents || []) {
    const id=task.childThreadId || task.id;
    if (!id || id===parent || task.remoteChild || (task.threadId && task.threadId!==parent)) continue;
    if (!first.has(id) || time(task.startedAt)<time(first.get(id).startedAt)) first.set(id,task);
    if (rolled.has(task.runId)) {
      if (!excluded.has(id)) excluded.set(id,new Set());
      excluded.get(id).add(task.id);
      continue;
    }
    const old=tasks.get(id);
    if (!old || time(task.startedAt)>=time(old.startedAt)) tasks.set(id,task);
  }
  for (const id of directory?.get(parent)?.memberCascadeIds || []) {
    if (!tasks.has(id) && !excluded.has(id)) tasks.set(id,{childThreadId:id});
  }
  const result=[];
  for (const [id,task] of tasks) {
    const entry=directory?.get(id);
    if (entry?.excludedChild || (entry?.parentId && entry.parentId!==parent)) continue;
    const index=result.length+1;
    const started=time(task.startedAt);
    const taskRunning=['pending','preparing','starting','running','waiting'].includes(task.status);
    const activeSince=entry?.activityRunStartedAtMs;
    const newerRun=entry?.isMainRunning && (!task.status ||
      (activeSince ? activeSince>=(time(task.completedAt) || time(task.updatedAt) || started) :
        !task.completedAt || entry.updatedAtMs>time(task.completedAt)));
    // A pending delegation and its running directory entry can describe the same run.
    const currentTask=taskRunning || !newerRun;
    const entryTime=Math.max(entry?.updatedAtMs || 0,activeSince || 0);
    const staleEntry=taskRunning && entryTime>0 && entryTime<started;
    const selection=staleEntry ? undefined : entry?.modelSelection;
    const taskModel=currentTask && task.model;
    const modelSelection=taskModel && taskModel!==selection?.model ? {model:taskModel} : selection;
    const isRunning=!!(taskRunning || newerRun);
    const excludedTasks=excluded.get(id);
    result.push({cascadeId:id,agentId:id,index,agentOrdinal:index,agentKind:'subagent',
      childThreadId:task.childThreadId,startedAtMs:(newerRun && activeSince) || started || entry?.startedAtMs,
      role:task.title || entry?.title || (currentTask ? task.executedModel || task.model || task.driver : undefined),
      executedModel:currentTask ? task.executedModel : undefined,
      modelSelection,
      liveActivity:isRunning && !staleEntry ? entry?.mainActivity : undefined,
      excludedTasks,initialTaskRolledBack:excludedTasks?.has(first.get(id)?.id),
      stepCount:entry?.stepCount,
      isRunning});
  }
  return result;
}

export function threadDirectory(threads, summaries = {}, projects = new Map()) {
  const map = new Map();
  for (const t of [...threads].sort((a,b)=>time(b.updatedAt)-time(a.updatedAt))) {
    if (t.archivedAt || t.deletedAt) continue;
    const status = t.activityRunStatus || t.status;
    const isRunning = ['preparing','starting','running','waiting'].includes(status);
    map.set(t.id, {
      title:t.title, cascadeId:t.id, isRunning, isMainRunning:isRunning,
      parentId:t.lineage?.relationshipToParent==='subagent' && !t.lineage.sideChat ? t.lineage.parentThreadId : null,
      excludedChild:!!(t.lineage?.sideChat || (t.lineage?.relationshipToParent && t.lineage.relationshipToParent!=='subagent')),
      activityRunStartedAtMs:time(t.activityRunStartedAt || t.latestRun?.startedAt),
      startedAtMs:time(t.createdAt || t.activityRunStartedAt),
      runningSubagentCount:t.runningSubagentCount || 0,modelSelection:t.modelSelection,
      stepCount:summaries[t.id]?.stepCount,legacyTurns:summaries[t.id]?.legacyTurns,
      updatedAtMs:time(t.updatedAt), workspaceName:projects.get(t.projectId) || t.workspaceName,
      mainActivity:isRunning ? activity(t,null,time(t.activityRunStartedAt || t.latestRun?.startedAt)) : null,
    });
  }
  for (const row of [...map.values()].sort((a,b)=>a.startedAtMs-b.startedAtMs)) {
    const parent=map.get(row.parentId);
    if (parent && parent!==row) (parent.memberCascadeIds ??= []).push(row.cascadeId);
  }
  for (const row of map.values()) if (row.memberCascadeIds) {
    row.subagents=subagentRows(null,map,row.cascadeId);
    row.subagentCount=row.subagents.length;
    row.runningSubagentCount=row.subagents.filter(a=>a.isRunning).length;
    row.totalStepCount=row.subagents.reduce((n,a)=>n+(a.stepCount || 0),row.stepCount || 0);
    row.isRunning ||= row.runningSubagentCount>0;
  }
  return map;
}
