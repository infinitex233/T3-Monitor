import { estimate } from './pricing.js';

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
const mean = values => values.length ? values.reduce((a,b) => a + b, 0) / values.length : null;

export function conversation({ thread, threadId, projection, context }, now = Date.now()) {
  const cascadeId = thread?.id || threadId || '';
  const p = projection?.thread?.id === cascadeId ? projection : null;
  const rolled = new Set(p?.runs?.filter(r => r.status === 'rolled_back').map(r => r.id));
  const runs = new Map(p?.attempts?.map(a => [a.id, a.runId]));
  const replies = new Map();
  for (const m of p?.messages || []) {
    if (m.role !== 'assistant' || !m.runId || !m.text) continue;
    const list = replies.get(m.runId) || [];
    list.push({ time: time(m.createdAt), length: m.text.length });
    replies.set(m.runId, list);
  }
  const total = empty();
  const steps = [];
  let cacheKnown = true;
  let lastContext;
  const seen = new Set();
  for (const turn of p?.providerTurns || []) {
    const run = runs.get(turn.runAttemptId);
    const usage = turn.turnTokenUsage;
    if (turn.promptDropped || rolled.has(run) || usage?.localCommand || seen.has(turn.id)) continue;
    seen.add(turn.id);
    if (turn.tokenUsage && (!p.thread.activeProviderThreadId || turn.providerThreadId === p.thread.activeProviderThreadId)) {
      lastContext = turn.tokenUsage;
    }
    const start = time(turn.startedAt);
    const end = time(turn.completedAt);
    const running = turn.status === 'running';
    const stop = end || (running ? now : 0);
    const messages = (replies.get(run) || []).filter(m => start && m.time >= start && m.time <= stop);
    const first = messages.length ? Math.min(...messages.map(m => m.time)) : 0;
    const input = count(usage?.inputTokens);
    const out = count(usage?.outputTokens);
    const tokens = split(input, usage?.cachedInputTokens, out, usage?.reasoningTokens);
    if (input && usage?.cachedInputTokens == null) cacheKnown = false;
    add(total, tokens);
    const model = turn.model || usage?.models?.[0] || thread?.modelSelection?.model || '—';
    const estimated = running && !out ? messages.reduce((n,m) => n + m.length, 0) / 4 : 0;
    const elapsed = first && stop > first ? (stop - first) / 1000 : 0;
    steps.push({
      ...tokens, cascadeId, stepIndex: steps.length + 1, createdAtMs: start, completedAtMs: end,
      modelLabel: model, modelShort: model, modelUpstream: model, isRunning: running,
      usageKnown: usage?.usageStatus === 'complete', status: turn.status,
      contextTokens: turn.tokenUsage?.usedTokens ?? null, ...estimate(model, usage, start),
      ttftSec: first > start ? (first - start) / 1000 : null,
      totalDurationSec: start && stop > start ? (stop - start) / 1000 : null,
      tokPerSec: elapsed >= 0.25 && (out || estimated) ? (out || estimated) / elapsed : null,
      cacheHitPct: pct(usage?.cachedInputTokens, input),
    });
  }
  steps.sort((a,b) => b.createdAtMs - a.createdAtMs || b.stepIndex - a.stepIndex);
  const last = steps[0];
  const rates = steps.map(s => s.tokPerSec).filter(Number.isFinite);
  const delays = steps.map(s => s.ttftSec).filter(Number.isFinite);
  const isRunning = Boolean(['preparing','starting','running','waiting'].includes(thread?.status) || last?.isRunning || thread?.latestRun?.status === 'running');
  const ctx = p ? context ?? lastContext : null;
  const used = ctx?.usedTokens;
  const max = ctx?.maxTokens;
  const unpriced = steps.filter(s => s.costUsd == null).length;
  const sessionCost = ctx?.cost?.currency === 'USD' ? ctx.cost.amount :
    steps.length && !unpriced ? steps.reduce((sum,s) => sum + s.costUsd, 0) : null;
  return {
    ...total, cascadeId, title: thread?.title || p?.thread.title || 'T3 Code',
    agentId: 'main', isMain: true, isRunning, isMainRunning: isRunning,
    model: last?.modelLabel || thread?.modelSelection?.model, stepCount: steps.length,
    recentSteps: steps, latestTokPerSec: last?.tokPerSec ?? null,
    latestTtftSec: last?.ttftSec ?? null, avgTokPerSec: mean(rates),
    speedSummary: { sampleCount: rates.length, avgTokPerSec: mean(rates) },
    ttftSummary: { sampleCount: delays.length, avgSec: mean(delays) },
    latestStepCostUsd: last?.costUsd ?? null, sessionCostUsd: sessionCost, sessionUnpricedCalls: unpriced,
    hasReportedUsage: steps.some(s => s.usageKnown || s.totalTokens > 0),
    latestCacheHitPct: last?.cacheHitPct ?? pct(ctx?.cachedInputTokens, ctx?.inputTokens),
    sessionCacheHitPct: cacheKnown ? total.cacheHitPct : null,
    latestPromptTokens: last?.inputTokens + last?.cacheReadTokens || ctx?.inputTokens,
    context: { totalTokens: used ?? null, limitTokens: max, unclassifiedTokens: max ? used : null },
    contextUsedPct: pct(used, max),
    subagentCount: p?.subagents?.length || 0,
    runningSubagentCount: thread?.runningSubagentCount || 0,
    subagents: subagentRows(p),
    mainActivity: isRunning ? { phase: 'thinking', startedAtMs: last?.createdAtMs } : null,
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

export function threadDirectory(threads) {
  const map = new Map();
  for (const t of threads) {
    if (t.archivedAt || t.deletedAt) continue;
    const status = t.activityRunStatus || t.status;
    const isRunning = ['preparing','starting','running','waiting'].includes(status);
    map.set(t.id, {
      title:t.title, cascadeId:t.id, isRunning, isMainRunning:isRunning,
      runningSubagentCount:t.runningSubagentCount || 0, subagentCount:t.runningSubagentCount || 0,
      mainActivity:isRunning ? {phase:status === 'waiting' ? 'waiting' : 'thinking',
        detail:t.modelSelection?.model, startedAtMs:time(t.activityRunStartedAt || t.latestRun?.startedAt),
        waitingApproval:!!t.pendingRuntimeRequest, signature:status} : null,
    });
  }
  return map;
}
