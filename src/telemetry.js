import { speedMetric, summarizeSpeed, summarizeTtft } from '../trajectory-metrics.mjs';
import { contextWindow } from './context.js';
import { estimate, identify } from './pricing.js';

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
function activity(thread, projection, start) {
  const item = projection?.turnItems?.findLast(i=>['running','in_progress','pending'].includes(i.status));
  const waitingApproval = !!(thread?.pendingRuntimeRequest || thread?.pendingApprovalCount);
  const key = {command_execution:'run_command',dynamic_tool:'tool_call',file_change:'edit_file',
    web_search:'search_web',reasoning:'thinking',assistant_message:'responding',subagent:'waiting_subagent',
    file_search:'find_file',context_compaction:'compacting'}[item?.type];
  const status = thread?.activityRunStatus || thread?.status;
  const actionKey = thread?.pendingUserInputCount ? 'ask_question' : status==='waiting' ? 'waiting'
    : key || (status==='starting' ? 'starting' : 'running');
  return {phase:actionKey,actionKey,waitingApproval,startedAtMs:start,
    detail:thread?.modelSelection?.model,signature:actionKey+':'+start};
}

export function validTurns(p) {
  const rolled = new Set(p?.runs?.filter(r => r.status === 'rolled_back').map(r => r.id));
  const runs = new Map(p?.attempts?.map(a => [a.id, a.runId]));
  const seen = new Set();
  return (p?.providerTurns || []).filter(turn=>{
    if (turn.promptDropped || rolled.has(runs.get(turn.runAttemptId)) ||
        turn.turnTokenUsage?.localCommand || seen.has(turn.id)) return false;
    seen.add(turn.id);
    return true;
  });
}

// Provider arrays are immutable snapshots. Keep unchanged historical rows across
// live projection updates, but always recheck the final turn counters first.
const memo = new WeakMap();
const forSpeed = r => r.decodeStartSec==null ? r :
  {...r,nativeTtftSec:r.decodeStartSec,outputTokens:r.decodeTokens??r.outputTokens};
function requestSteps(turn, records, cascadeId, model) {
  const usage=turn.turnTokenUsage;
  const running = turn.status==='running';
  // Reject stale/incomplete local files when T3 has final counters.
  const detailed = records?.length && (usage?.usageStatus!=='complete' ||
    (records.reduce((sum,r)=>sum+r.inputTokens+r.cacheReadTokens,0)===usage.inputTokens &&
     records.reduce((sum,r)=>sum+r.outputTokens,0)===usage.outputTokens));
  const cached = detailed && memo.get(records);
  if (cached && cached.turn === turn.id && cached.cascadeId === cascadeId &&
      cached.status === turn.status && cached.model === model) return cached.rows;
  const rows = (detailed ? records : [null]).map(native=>{
    const u = native ? {inputTokens:native.inputTokens+native.cacheReadTokens,cachedInputTokens:native.cacheReadTokens,
      cacheCreationTokens:native.cacheCreationTokens, outputTokens:native.outputTokens,
      reasoningTokens:native.thinkingTokens, usageStatus:native.isComplete?'complete':'partial'} : usage;
    const start = native?.createdAtMs || time(turn.startedAt);
    const end = native ? start+Math.round(native.totalDurationSec*1000) : time(turn.completedAt);
    const input = count(u?.inputTokens);
    const tokens = split(input,u?.cachedInputTokens,count(u?.outputTokens),u?.reasoningTokens);
    const raw = native?.responseModel || native?.modelKey || model;
    const identity = identify(raw,start,native?.source==='agy' ? native : undefined);
    const {price,...labels} = identity;
    const metric = native && speedMetric(forSpeed(native));
    const ttft = native?.ttftSource==='unavailable' ? null : native?.nativeTtftSec;
    const ttftSec = Number.isFinite(ttft) && ttft>=0 && ttft<=native.totalDurationSec+0.01 ? ttft : null;
    return {...tokens,...labels,cascadeId,turnId:turn.id,createdAtMs:start,completedAtMs:end,
      isRunning:!native && running,isComplete:native?.isComplete ?? !!end,
      usageKnown:u?.usageStatus==='complete',status:turn.status,
      granularity:native?'request':'turn',contextTokens:native?input:turn.tokenUsage?.usedTokens ?? null,
      ...estimate(raw,u,start,!!native,undefined,identity),
      ttftSec,nativeTtftSec:ttftSec,ttftSource:native?.ttftSource,
      totalDurationSec:native?.totalDurationSec ?? (start && end>start ? (end-start)/1000 : null),
      tokPerSec:metric?.value ?? null,selectedSpeedReason:metric?.reason || (!metric ? 'missing_ttft' : null),
      cacheHitPct:pct(u?.cachedInputTokens,input),agentId:'main',isMain:true};
  });
  if (detailed) memo.set(records, {turn:turn.id,cascadeId,status:turn.status,model,rows});
  return rows;
}

export function conversation({thread,threadId,projection,context,requests={}}, now=Date.now()) {
  const cascadeId=thread?.id || threadId || '';
  const p=projection?.thread?.id===cascadeId ? projection : null;
  const turns=validTurns(p);
  const steps=[],samples=[];
  let lastContext;
  for (const turn of turns) {
    if (turn.tokenUsage && (!p.thread.activeProviderThreadId || turn.providerThreadId===p.thread.activeProviderThreadId))
      lastContext=turn.tokenUsage;
    const model=turn.model || turn.turnTokenUsage?.models?.[0] || thread?.modelSelection?.model || '—';
    const rows=requestSteps(turn,requests[turn.id],cascadeId,model);
    if (rows[0].granularity==='request') samples.push(...requests[turn.id]);
    for (const row of rows) steps.push({...row,stepIndex:steps.length+1});
  }
  steps.sort((a,b)=>b.createdAtMs-a.createdAtMs || b.stepIndex-a.stepIndex);
  const last=steps[0], total=empty();
  for (const step of steps) add(total,{...step,calls:1,unpricedCalls:Number(step.costUsd==null)});
  const speedSummary=summarizeSpeed(samples.map(forSpeed));
  const ttftSummary=summarizeTtft(samples.filter(s=>s.ttftSource!=='unavailable'));
  const isRunning=!!(thread?.isRunning || ['preparing','starting','running','waiting'].includes(thread?.activityRunStatus || thread?.status) ||
    turns.some(t=>t.status==='running') || thread?.latestRun?.status==='running');
  const ctx=p ? context?.usedTokens != null && context.usedTokens===lastContext?.usedTokens
    ? {...lastContext,...context} : context ?? lastContext : null;
  const latest=last?.granularity==='request'
    ? requests[last.turnId]?.findLast(r=>r.createdAtMs===last.createdAtMs) : null;
  const window=contextWindow(ctx,latest);
  const used=window.totalTokens,max=window.limitTokens;
  const unpriced=total.unpricedCalls;
  const subagents=subagentRows(p);
  const recent=steps.find(s=>s.tokPerSec && s.modelUpstream===last.modelUpstream &&
    s.turnId===last.turnId && now>=s.completedAtMs && now-s.completedAtMs<=120000);
  return {
    ...total,cascadeId,title:thread?.title || p?.thread.title || 'T3 Code',
    agentId:'main',isMain:true,isRunning,isMainRunning:isRunning,loading:!!cascadeId && !p,
    model:last?.modelLabel || thread?.modelSelection?.model,stepCount:p ? steps.length : undefined,
    recentSteps:steps,latestTokPerSec:isRunning && recent!==last ? null : last?.tokPerSec ?? null,
    lastKnownTokPerSec:isRunning ? recent?.tokPerSec ?? null : null,
    latestTtftSec:last?.ttftSec ?? null,
    avgTokPerSec:speedSummary.avgTokPerSec,speedSummary,ttftSummary,
    latestSpeedReason:last?.selectedSpeedReason,
    latestStepCostUsd:last?.costUsd ?? null,sessionCostUsd:steps.length>unpriced ? total.costUsd : null,
    sessionUnpricedCalls:unpriced,hasReportedUsage:steps.some(s=>s.usageKnown || s.totalTokens>0),
    latestCacheHitPct:last?.cacheHitPct ?? pct(ctx?.cachedInputTokens,ctx?.inputTokens),
    sessionCacheHitPct:steps.some(s=>s.cacheHitPct==null && s.inputTokens>0) ? null : total.cacheHitPct,
    latestPromptTokens:ctx?.inputTokens ?? (last?.granularity==='request'?last.inputTokens+last.cacheReadTokens:null),
    context:window,contextUsedPct:pct(used,max),
    subagentCount:subagents.length,runningSubagentCount:thread?.runningSubagentCount ?? subagents.filter(s=>s.isRunning).length,
    subagents,mainActivity:isRunning ? activity(thread,p,time(turns.at(-1)?.startedAt)) : null,
  };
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
  const resolution = endMs - startMs <= 48 * hour ? 'hour' : 'day';
  const input = { sinceDay: day(startMs), untilDay: day(endMs), resolution,
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone, maxStaleMs: 30000 };
  if (key === 'custom' || resolution === 'hour') {
    input.sinceTime = new Date(startMs).toISOString();
    input.untilTime = new Date(endMs).toISOString();
  }
  return { range: {key, startMs, endMs}, input };
}

function collect(map, name, row) {
  if (!map.has(name)) map.set(name, { ...empty(), name, label: name, shortName: name, upstreamName: name });
  add(map.get(name), row);
}

export function aggregate(summary, request) {
  const selectedRange = { ...request.range };
  const hourly = request.input.resolution === 'hour';
  const models = new Map(), sources = new Map(), slots = new Map();
  const account = empty();
  for (const b of summary.buckets) {
    const t = b.totals;
    const input = count(t.uncachedInputTokens) + count(t.cachedInputTokens) + count(t.cacheCreationTokens);
    const row = { ...split(input, t.cachedInputTokens, count(t.outputTokens), t.reasoningTokens),
      calls: b.records, unpricedCalls: b.unpricedRecords, costUsd: b.costUsd, savedCostUsd: b.cacheSavingsUsd };
    const ms = Date.parse(hourly && b.hourStart || b.day + 'T00:00:00');
    if (!Number.isFinite(ms)) continue;
    const slot = slots.get(ms) || {...empty(), byModel: new Map()};
    slots.set(ms, slot);
    add(slot, row);
    add(account, row);
    collect(models, b.model, row);
    collect(sources, b.provider, row);
    collect(slot.byModel, b.model, row);
  }
  if (selectedRange.key === 'all') selectedRange.startMs = Math.min(selectedRange.endMs, ...slots.keys());
  const cursor = new Date(selectedRange.startMs);
  cursor.setMinutes(0,0,0);
  if (!hourly) cursor.setHours(0);
  const trendSeries = [];
  while (+cursor <= selectedRange.endMs && trendSeries.length < 10000) {
    const startMs = +cursor;
    const {byModel, ...slot} = slots.get(startMs) || empty();
    const label = hourly ? pad(cursor.getHours()) + ':00' : (cursor.getMonth()+1) + '/' + pad(cursor.getDate());
    if (hourly) cursor.setTime(+cursor + hour);
    else cursor.setDate(cursor.getDate() + 1);
    trendSeries.push({ ...slot, index: trendSeries.length, startMs, endMs: +cursor, label,
      fullLabel: day(startMs) + (hourly ? ' ' + label : ''), granularity: hourly ? 'hour' : 'day',
      tokens: slot.totalTokens, models: byModel ? [...byModel.values()] : [] });
  }
  return {
    consumption: { selectedRange, account, trendSeries, sourcesBreakdown: [...sources.values()],
      trendStartMs: trendSeries[0]?.startMs, trendEndMs: trendSeries.at(-1)?.endMs },
    modelBreakdown: [...models.values()],
  };
}

export function subagentRows(projection) {
  return (projection?.subagents || []).map((agent, i) => ({
    cascadeId: agent.childThreadId || agent.id,
    agentId: agent.id, index: i + 1, agentOrdinal: i + 1, agentKind: 'subagent',
    role: agent.title || agent.executedModel || agent.model || agent.driver,
    isRunning: ['pending','running','waiting'].includes(agent.status),
    liveActivity: { phase: agent.status === 'running' ? 'thinking' : agent.status,
      startedAtMs: time(agent.startedAt), signature: agent.status },
  }));
}

export function threadDirectory(threads, summaries = {}, projects = new Map()) {
  const map = new Map();
  for (const t of [...threads].sort((a,b)=>time(b.updatedAt)-time(a.updatedAt))) {
    if (t.archivedAt || t.deletedAt) continue;
    const status = t.activityRunStatus || t.status;
    const isRunning = ['preparing','starting','running','waiting'].includes(status);
    map.set(t.id, {
      title:t.title, cascadeId:t.id, isRunning, isMainRunning:isRunning,
      runningSubagentCount:t.runningSubagentCount || 0,modelSelection:t.modelSelection,
      stepCount:summaries[t.id]?.stepCount, updatedAtMs:time(t.updatedAt), workspaceName:projects.get(t.projectId) || t.workspaceName,
      mainActivity:isRunning ? activity(t,null,time(t.activityRunStartedAt || t.latestRun?.startedAt)) : null,
    });
  }
  return map;
}
