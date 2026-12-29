import test from 'node:test';
import assert from 'node:assert/strict';
import { aggregate, conversation, threadDirectory, usageRequest } from '../src/telemetry.js';
import { estimate } from '../src/pricing.js';
import { acceptThread, acceptUsage, telemetryStore, selectConversation } from '../src/store/telemetryStore.js';
import { buildCapsuleSlotContext } from '../src/components/widgets/CapsuleBarWidget.js';
import { buildConsumptionMarkdownReport, buildConsumptionXlsx, buildStepsXlsx } from '../src/core/reportExporter.js';
import { normalizeWindowMountMode } from '../shared/settings-normalization.mjs';
import { integrate } from '../scripts/host.mjs';

const usage = {usageStatus:'complete', inputTokens:1000, cachedInputTokens:600, outputTokens:100,
  reasoningTokens:40, models:['auto/gpt-6.3-astra']};
const turn = {id:'t', startedAt:{epochMilliseconds:1000}, completedAt:3500, runAttemptId:'a',
  tokenUsage:{usedTokens:2400,maxTokens:4000,inputTokens:2000}, turnTokenUsage:usage};
const projection = {thread:{id:'A'}, providerTurns:[turn], attempts:[{id:'a',runId:'r'}],
  messages:[{runId:'r',role:'assistant',createdAt:1500,text:'test'}]};
const snapshot = {threadId:'A',environmentId:'local',projection};

test('only composer mounting is supported, including legacy settings', () => {
  for (const raw of ['sidebar','floating','dual',null]) assert.equal(normalizeWindowMountMode(raw,false),'composer');
  assert.throws(() => integrate('different release'), /Unsupported/);
});

test('context, billed input and reasoning stay separate', () => {
  const c = conversation(snapshot);
  assert.equal(c.totalTokens,1100);
  assert.equal(c.inputTokens,400);
  assert.equal(c.cacheReadTokens,600);
  assert.equal(c.responseTokens,60);
  assert.equal(c.contextUsedPct,60);
  assert.equal(c.latestTtftSec,0.5);
  assert.equal(c.latestTokPerSec,50);
  assert.equal(c.latestCacheHitPct,60);
  assert.ok(Math.abs(c.sessionCostUsd - 0.00744) < 1e-9);
  assert.equal(buildStepsXlsx(c.recentSteps)[0],80);
});

test('streaming estimate never adds to billed usage', () => {
  const active = conversation({...snapshot,projection:{...projection,providerTurns:[{...turn,
    status:'running',completedAt:null,turnTokenUsage:null,tokenUsage:null}]}},2500);
  assert.equal(active.latestTokPerSec,1);
  assert.equal(active.hasReportedUsage,false);
  assert.equal(active.sessionCostUsd,null);
  const slot = buildCapsuleSlotContext({activeConversation:active});
  assert.equal(slot.usedPct,null);
  assert.equal(slot.cacheHitPct,null);
});

test('do not count dropped, duplicated, local or rolled-back turns', () => {
  const turns=[turn,turn,{...turn,id:'b',promptDropped:true},
    {...turn,id:'c',turnTokenUsage:{...usage,localCommand:true}}];
  assert.equal(conversation({...snapshot,projection:{...projection,providerTurns:turns}}).stepCount,1);
  const undo = conversation({...snapshot,projection:{...projection,runs:[{id:'r',status:'rolled_back'}]}});
  assert.equal(undo.totalTokens,0);
  assert.equal(undo.contextUsedPct,null);
});

test('unavailable, mixed and unpriced models remain unknown', () => {
  for (const changes of [{usageStatus:'partial'},{cacheCreationTokens:10},{models:['one','two']}]) {
    assert.equal(estimate('auto/gpt-6.3-astra',{...usage,...changes}).costUsd,null);
  }
  assert.equal(estimate('unknown',usage).costUsd,null);
  assert.equal(estimate('custom/gpt-6.3-astra',usage).costUsd,null);
});

const now = +new Date(2026,11,29,12,30);
const today = usageRequest({selectedTimeRange:'today'},now);
test('hourly T3 queries include instants and use the local day', () => {
  assert.equal(today.input.sinceDay,'2026-12-29');
  assert.equal(Date.parse(today.input.untilTime),now);
  assert.equal(new Date(today.input.sinceTime).getHours(),0);
  const rolling = usageRequest({selectedTimeRange:'24h'},now);
  assert.equal(now - Date.parse(rolling.input.sinceTime),86400000);
  assert.equal(usageRequest({selectedTimeRange:'7d'},now).input.sinceDay,'2026-12-23');
});

test('provider buckets reconcile with model and time-series totals and exports', () => {
  const rows = ['codex','claudeCode','antigravity','other'].map(provider => ({provider,model:'model',
    day:today.input.sinceDay,hourStart:today.input.sinceTime,records:3,costUsd:0.5,
    totals:{uncachedInputTokens:10,cachedInputTokens:30,cacheCreationTokens:5,outputTokens:20,reasoningTokens:10}}));
  const {consumption:c, modelBreakdown:m} = aggregate({buckets:rows},today);
  assert.equal(c.account.totalTokens,260);
  assert.equal(c.account.costUsd,2);
  assert.equal(c.sourcesBreakdown.length,4);
  assert.equal(c.account.calls,12);
  assert.equal(m[0].totalTokens,c.account.totalTokens);
  assert.equal(c.trendSeries[0].tokens,c.account.totalTokens);
  assert.match(buildConsumptionMarkdownReport(c,m),/260/);
  assert.deepEqual([...buildConsumptionXlsx(c,m).slice(0,2)],[80,75]);
});

test('thread selection follows the host and ignores stale cross-environment usage', () => {
  const directory=threadDirectory([{id:'A',status:'idle'},{id:'B',status:'running'},
    {id:'C',archivedAt:'2026-01-01'}]);
  acceptThread({...snapshot,directory});
  assert.equal(telemetryStore.getState().telemetry.runningConversations.length,1);
  selectConversation('B');
  acceptThread({...snapshot,directory,selected:{threadId:'B'}});
  assert.equal(telemetryStore.getState().telemetry.activeConversation.cascadeId,'B');
  acceptThread({...snapshot,environmentId:'other',threadId:'C'});
  acceptUsage('local',today,{data:{buckets:[]}});
  assert.equal(telemetryStore.getState().telemetry.consumption,undefined);
  assert.equal(telemetryStore.getState().telemetry.activeConversation.totalTokens,0);
});
