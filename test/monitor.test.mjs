import test from 'node:test';
import assert from 'node:assert/strict';
import { aggregate, combineUsage, conversation, threadDirectory, usageRequest } from '../src/telemetry.js';
import { estimate } from '../src/pricing.js';
import { resolveModelDisplayInfo as display, mergeModelsByDisplayName } from '../src/core/formatters.js';
import { modelParts, stripProviderPrefix } from '../shared/model-identity.mjs';
import { acceptThread, acceptUsage, telemetryStore, selectConversation, selectConsumptionTimeRange } from '../src/store/telemetryStore.js';
import { buildCapsuleSlotContext } from '../src/components/widgets/CapsuleBarWidget.js';
import { buildConsumptionMarkdownReport, buildConsumptionXlsx, buildStepsXlsx } from '../src/core/reportExporter.js';
import { normalizeWindowMountMode } from '../shared/settings-normalization.mjs';
import { integrate } from '../scripts/host.mjs';
import { usageDateLabels,formatDateSpanBadge } from '../src/core/formatters.js';
import { i18nStore,setI18nLanguage } from '../src/i18n/index.js';

test('usage header shortens relative dates and keeps exact custom boundaries and chart years',t=>{
  const prior=i18nStore.getState().language;
  t.after(()=>setI18nLanguage(prior));
  const startMs=+new Date(2026,11,31,12,34),endMs=+new Date(2027,0,1,12,34);
  const labels=(key,end=endMs)=>usageDateLabels({key,startMs,endMs:end});
  setI18nLanguage('zh-CN');
  for(const key of ['24h','7d','14d','30d']){
    assert.equal(labels(key).label,'12月31日 ~ 1月1日');
    assert.equal(labels(key).title,'2026-12-31 12:34 ~ 2027-01-01 12:34');
  }
  assert.equal(labels('all').label,'26/12/31 ~ 27/01/01');
  assert.equal(labels('custom').compact,'26/12/31–27/01/01');
  assert.equal(labels('custom',+new Date(2027,0,1)).label,'12月31日');
  assert.match(formatDateSpanBadge(startMs,endMs),/2026.*2027/);
  setI18nLanguage('en-US');
  assert.equal(labels('24h').label,'Dec 31 ~ Jan 1');
  assert.equal(labels('today',startMs).label,'Dec 31');
});

const usage = {usageStatus:'complete', inputTokens:1000, cachedInputTokens:600, outputTokens:100,
  reasoningTokens:40, models:['auto/gpt-6.3-astra']};
const turn = {id:'t', startedAt:{epochMilliseconds:1000}, completedAt:3500, runAttemptId:'a',
  tokenUsage:{usedTokens:2400,maxTokens:4000,inputTokens:2000}, turnTokenUsage:usage};
const projection = {thread:{id:'A'}, providerTurns:[turn], attempts:[{id:'a',runId:'r'}],
  messages:[{runId:'r',role:'assistant',createdAt:1500,text:'test'}]};
const snapshot = {threadId:'A',environmentId:'local',projection};

test('Live shows recorded effort, session model omits it and raw IDs retain their route',()=>{
  const records=[{source:'codex',modelKey:'gpt-6.3-astra',effort:'high',createdAtMs:1000,
    inputTokens:400,cacheReadTokens:600,outputTokens:100,thinkingTokens:40,isComplete:true}];
  const render=(model,options)=>conversation({...snapshot,requests:{t:records},
    projection:{...projection,runs:[{id:'r',modelSelection:{model,options}}]}});
  const auto='auto/gpt-6.3-astra',opts=[{id:'reasoningEffort',value:'medium'}];
  const active=render(auto,opts);
  assert.equal(display(active.recentSteps[0]).text,'6.3-astra high');
  assert.equal(display(active.recentSteps[0],true).text,auto+' high');
  assert.equal(display(active).text,'6.3-astra');
  assert.equal(display(active.recentSteps[0].modelSummary).text,'6.3-astra');
  records[0]={...records[0],effort:undefined};
  assert.equal(display(render(auto,[]).recentSteps[0]).text,'6.3-astra');
  assert.equal(display(render(auto,opts).recentSteps[0]).text,'6.3-astra medium');
  assert.equal(display(render('gpt-6.2-astra',opts).recentSteps[0]).text,'6.3-astra');
});

test('provider-specific names retain version, original spelling and known effort',()=>{
  const agy = {source:'agy',modelKey:'MODEL_PLACEHOLDER_M559',responseModel:'gemini-4-helium',
    modelDisplayName:'Gemini Helium (XHigh)',inputTokens:400,cacheReadTokens:600,outputTokens:100,
    thinkingTokens:40,isComplete:true,createdAtMs:1000};
  const native = conversation({...snapshot,requests:{t:[agy]}});
  assert.equal(display(native.recentSteps[0]).text,'helium xhigh');
  assert.equal(display(native.recentSteps[0],true).text,'gemini-4-helium xhigh');
  assert.equal(display(native).text,'helium');
  for(const [model,option,effort,short,name] of [
    ['gemini-4-helium','thought_level','xhigh','helium','gemini-helium'],
    ['gemini-4-neon','thought_level','high','neon','gemini-neon'],
    ['claude-opus-4-6','effort','high','opus-4.6','claude-opus-4.6'],
    ['claude-sonnet-4-6','reasoning_effort','medium','sonnet-4.6','claude-sonnet-4.6'],
    ['codex/gpt-6.3-astra','reasoningEffort','high','6.3-astra','gpt-6.3-astra']]) {
    const c=conversation({...snapshot,projection:{...projection,providerTurns:[{...turn,model}],
      runs:[{id:'r',modelSelection:{model,options:[{id:option,value:effort}]}}]}});
    assert.equal(display(c.recentSteps[0]).text,short+' '+effort);
    assert.equal(display(c.recentSteps[0],true).text,model+' '+effort);
    assert.equal(display(c).text,short);
    assert.equal(modelParts(model).name,name);
  }
  for(const id of ['gpt-5.1-codex-max','gpt-6.3-astra-pro','qwen-max','ldc/my-model',
    'ldc/gemini-pro-orchestrator','/gpt-6.3-astra','GPT-5-router/My-Model-high',
    'claude-sonnet-4.6-20261201','gemini-4.5-flash-preview','gemini-5-helium'])
    assert.equal(modelParts(id).name,id);
  assert.equal(modelParts('anthropic/claude-opus-4-6').name,'claude-opus-4.6');
  assert.equal(modelParts('google/gemini-4-neon').name,'gemini-neon');
  assert.equal(modelParts('openai/gpt-6.3-astra').name,'gpt-6.3-astra');
  for(const id of ['ldc/gpt-6.3-astra','custom/gpt-6.3-astra','openrouter/openai/gpt-6.3-astra','auto/ldc/gpt-6.3-astra'])
    assert.equal(modelParts(id).name,'gpt-6.3-astra');
  assert.equal(modelParts('ldc/gpt-6.3-astra-pro').name,'gpt-6.3-astra-pro');
  assert.equal(stripProviderPrefix('ldc/gemini-4-helium-xhigh'),'gemini-4-helium-xhigh');
  assert.equal(stripProviderPrefix('anthropic/claude-opus-4-6'),'claude-opus-4-6');
  const customLive=conversation({...snapshot,projection:{...projection,providerTurns:[{...turn,model:'ldc/gpt-6.3-astra'}],
    runs:[{id:'r',modelSelection:{model:'ldc/gpt-6.3-astra',options:[{id:'reasoningEffort',value:'high'}]}}]}});
  assert.equal(display(customLive.recentSteps[0]).text,'6.3-astra high');
  assert.equal(display(customLive.recentSteps[0],true).text,'ldc/gpt-6.3-astra high');
  assert.equal(customLive.recentSteps[0].modelUpstream,'ldc/gpt-6.3-astra');
  assert.equal(customLive.sessionCostUsd,conversation({...snapshot,projection:{...projection,providerTurns:[{...turn,model:'gpt-6.3-astra'}]}}).sessionCostUsd);
});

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
  assert.equal(c.latestTtftSec,null);
  assert.equal(c.latestTokPerSec,null);
  assert.equal(c.latestCacheHitPct,60);
  assert.ok(Math.abs(c.sessionCostUsd - 0.00744) < 1e-9);
  assert.equal(buildStepsXlsx(c.recentSteps)[0],80);
});

test('message text and arrival time never fabricate metrics', () => {
  const active = conversation({...snapshot,projection:{...projection,providerTurns:[{...turn,
    status:'running',completedAt:null,turnTokenUsage:null,tokenUsage:null}]}},2500);
  assert.equal(active.latestTokPerSec,null);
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
  assert.equal(estimate('ldc/my-model',usage).costUsd,null);
  assert.equal(estimate('ldc/gpt-6.3-astra-pro',usage).costUsd,null);
  const base=estimate('gpt-6.3-astra',usage).costUsd;
  assert.ok(base>0);
  for(const id of ['ldc/gpt-6.3-astra','custom/gpt-6.3-astra','openai/gpt-6.3-astra','openrouter/openai/gpt-6.3-astra'])
    assert.equal(estimate(id,usage).costUsd,base);
  for(const [routed,plain] of [
    ['auto/o3','o3'],
    ['auto/gemini-pro-orchestrator','gemini-pro-orchestrator'],
    ['codex/gpt-oss-120b-medium','gpt-oss-120b-medium'],
  ]) {
    const expected=estimate(plain,usage,now).costUsd;
    assert.ok(expected>0,plain);
    assert.equal(estimate(routed,usage,now).costUsd,expected,routed);
  }
  assert.equal(estimate('ldc/gemini-4-helium-xhigh',usage,now).costUsd,estimate('gemini-4-helium-xhigh',usage,now).costUsd);
  const agyPrefixed=estimate('ldc/gemini-4-helium',usage,now,true,{modelKey:'ldc/gemini-4-helium'}).costUsd;
  assert.ok(agyPrefixed>0);
  assert.equal(agyPrefixed,estimate('gemini-4-helium',usage,now,true).costUsd);
  assert.equal(estimate('ldc/gemini-4-helium',usage,now,true,{modelKey:'unknown',responseModel:'ldc/gemini-4-helium'}).costUsd,agyPrefixed);
  assert.equal(estimate('ldc/my-model',usage,now,true,{modelKey:'ldc/my-model'}).costUsd,null);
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

test('rolling 24h matches T3 hourStart exactly, including split rows across midnight', () => {
  const end = +new Date(2026,11,30,18,37,21,234);
  const req = usageRequest({selectedTimeRange:'24h'},end);
  const bucket = (index,day,tokens) => ({day,provider:'codex',model:'test',records:1,
    hourStart:new Date(req.range.startMs+index*3600000).toISOString(),totals:{uncachedInputTokens:tokens}});
  const {sinceDay,untilDay} = req.input;
  const buckets = [bucket(0,sinceDay,100),bucket(5,sinceDay,200),
    bucket(5,untilDay,300),bucket(23,untilDay,400)];
  const {consumption:{trendSeries:slots,account,trendStartMs,trendEndMs}} = aggregate({buckets},req);
  assert.equal(slots.length,24);
  assert.equal(trendStartMs,req.range.startMs);
  assert.equal(trendEndMs,end);
  assert.equal(slots[0].label,'18:37');
  assert.equal(slots[0].tokens,100);
  assert.equal(slots[1].tokens,0);
  assert.equal(slots[5].tokens,500);
  assert.equal(slots[5].models[0].calls,2);
  assert.equal(slots[23].tokens,400);
  assert.equal(slots.reduce((sum,s)=>sum+s.tokens,0),account.totalTokens);
  assert.equal(slots.reduce((sum,s)=>sum+s.calls,0),account.calls);
});

test('partial hours stop at the query end and daily ranges keep their final day', () => {
  const start = now-90*60000;
  const custom = usageRequest({selectedTimeRange:'custom',customStartMs:start,customEndMs:now});
  const {trendSeries} = aggregate({buckets:[]},custom).consumption;
  assert.equal(trendSeries.length,2);
  assert.equal(trendSeries.at(-1).endMs,now);
  const weekly = usageRequest({selectedTimeRange:'7d'},+new Date(2026,11,30));
  assert.equal(aggregate({buckets:[]},weekly).consumption.trendSeries.length,7);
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

const routed = {
  day:today.input.sinceDay, hourStart:today.input.sinceTime, provider:'codex', model:'auto/gpt-6.3-astra',
  records:3, unpricedRecords:3, costSource:'unpriced', costUsd:0, cacheSavingsUsd:0,
  totals:{uncachedInputTokens:30000,cachedInputTokens:420000,cacheCreationTokens:0,outputTokens:3000,reasoningTokens:1200},
};

test('Usage merges only matching identities after pricing and preserves source totals in both modes',()=>{
  const reported={...routed,provider:'other',model:'codex/gpt-6.3-astra',records:1,
    totals:{uncachedInputTokens:50000,cachedInputTokens:0,outputTokens:1},
    costUsd:0.25,costSource:'providerReported',unpricedRecords:0};
  const custom={...routed,provider:'ldc',model:'ldc/gpt-6.3-astra',records:2,unpricedRecords:2};
  const customCost=aggregate({buckets:[custom]},today).consumption.account.costUsd;
  assert.ok(customCost>0);
  const buckets=[routed,reported,custom,...['gemini-4-helium-xhigh','gemini-helium-high','gpt-6.2-astra']
    .map(model=>({...reported,model}))];
  const {consumption:c,modelBreakdown:m}=aggregate({buckets},today);
  assert.deepEqual(m.map(r=>r.name),['gpt-6.3-astra','gemini-helium','gpt-6.2-astra']);
  assert.equal(m[0].calls,6);
  assert.equal(m[0].unpricedCalls,0);
  assert.ok(Math.abs(m[0].costUsd-(0.778+customCost))<1e-9);
  assert.equal(m[0].cacheHitPct,Math.min(100,840000*100/950000));
  assert.deepEqual(m[0].routes.map(r=>[r.id,r.calls,r.costUsd]),[[routed.model,3,0.528],[reported.model,1,0.25],[custom.model,2,customCost]]);
  assert.equal(c.sourcesBreakdown.length,3);
  assert.equal(c.trendSeries.find(s=>s.calls).models.length,3);
  for(const modelDisplayMode of ['short','upstream']) {
    const displaySettings={modelDisplayMode};
    assert.deepEqual(mergeModelsByDisplayName(m,displaySettings).map(r=>r.displayText),m.map(r=>r.name));
    const md=buildConsumptionMarkdownReport(c,m,{displaySettings});
    const xlsx=Buffer.from(buildConsumptionXlsx(c,m,{displaySettings})).toString();
    for(const report of [md,xlsx]) {
      assert.match(report,/gpt-6\.3-astra/);
      assert.match(report,/gemini-helium/);
      assert.doesNotMatch(report,/(?:auto|codex|ldc)\/gpt-|gemini-4-helium/);
    }
  }
});

test('unpriced routed buckets match individual live requests across summaries and exports', () => {
  const live = estimate(routed.model, {...usage,inputTokens:150000,cachedInputTokens:140000,
    outputTokens:1000,reasoningTokens:400},now,true);
  for (const selectedTimeRange of ['today','24h','7d','all','custom']) {
    const req = usageRequest({selectedTimeRange,customStartMs:now-3600000,customEndMs:now},now);
    const bucket = {...routed,hourStart:req.input.sinceTime};
    const {consumption:c,modelBreakdown} = aggregate({buckets:[bucket]},req);
    const slot = c.trendSeries.find(s=>s.calls);
    for (const row of [c.account,modelBreakdown[0],c.sourcesBreakdown[0],slot,slot.models[0]]) {
      assert.equal(row.calls,3);
      assert.equal(row.totalTokens,453000);
      assert.equal(row.unpricedCalls,0);
      assert.ok(Math.abs(row.costUsd-3*live.costUsd)<1e-9);
      assert.equal(row.savedCostUsd,3.192);
    }
    assert.equal(c.account.costUsd,0.528);
    assert.match(buildConsumptionMarkdownReport(c,modelBreakdown),/\$0\.53/);
    assert.match(Buffer.from(buildConsumptionXlsx(c,modelBreakdown)).toString(),/<v>0\.528<\/v>/);
    assert.equal(bucket.costUsd,0);
  }
});

test('only fully unpriced, supported usage is estimated and single requests retain context tiers', () => {
  const account = (...buckets)=>aggregate({buckets},today).consumption.account;
  const single = {...routed,model:'codex/gpt-6.3-astra',records:1,unpricedRecords:1};
  assert.ok(Math.abs(account(single).costUsd-0.996)<1e-9);
  const paid = {...routed,costSource:'providerReported',unpricedRecords:0,costUsd:0.75,cacheSavingsUsd:0.25};
  const mixed = {...routed,costSource:'modelPriced',unpricedRecords:1,costUsd:0.5};
  assert.equal(account({...paid,costUsd:0}).costUsd,0);
  const sum = account(routed,paid,mixed);
  assert.equal(sum.calls,9);
  assert.equal(sum.costUsd,1.778);
  assert.equal(sum.unpricedCalls,1);
  assert.equal(sum.savedCostUsd,3.442);
  for (const model of ['ldc/gpt-6.3-astra','openrouter/openai/gpt-6.3-astra']) {
    const custom=account({...routed,model});
    assert.equal(custom.unpricedCalls,0);
    assert.equal(custom.costUsd,account(routed).costUsd);
  }
  for (const invalid of [{model:'auto/unlisted'},{model:'ldc/my-model'},{model:'ldc/gpt-6.3-astra-pro'},
    {totals:{...routed.totals,cacheCreationTokens:1}},{totals:{...routed.totals,cachedInputTokens:undefined}}]) {
    assert.equal(account({...routed,...invalid}).unpricedCalls,3);
  }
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

test('only a complete usage snapshot survives a pending refresh in the same scope', () => {
  const read = () => telemetryStore.getState().telemetry;
  const pending = {isPending:true};
  const ready = {data:{buckets:[]}};
  acceptThread(snapshot);
  const send = (request, result) => acceptUsage('local', request, result);
  send(today, ready);
  const cached = read().consumption;
  assert.ok(cached);
  send(usageRequest({selectedTimeRange:'today'},now+1000), pending);
  assert.equal(read().consumption, cached);
  send(usageRequest({selectedTimeRange:'today'},now+86400000), pending);
  assert.equal(read().consumption, undefined);
  send(today, ready);
  send(today, {error:true});
  assert.equal(read().usageState, 'error');
  assert.equal(read().consumption, undefined);
  send(today, ready);
  send(today, {data:{buckets:[],accessRequests:[{}]}});
  assert.equal(read().usageState, 'restricted');
  assert.equal(read().consumption, undefined);
  send(today, ready);
  acceptThread({...snapshot,environmentId:'remote'});
  acceptUsage('remote',today,pending);
  assert.equal(read().consumption, undefined);
  assert.equal(read().usageState, 'loading');
});

test('refresh handles rolling windows and never reuses a different custom interval', () => {
  acceptThread(snapshot);
  const request = (time, result) => {
    acceptUsage('local',usageRequest(telemetryStore.getState(),time),result);
    return telemetryStore.getState().telemetry.consumption;
  };
  const ready = {data:{buckets:[]}}, pending = {isPending:true};
  selectConsumptionTimeRange('24h');
  const rolling = request(now, ready);
  assert.ok(rolling);
  assert.equal(request(now+60000,pending), rolling);
  assert.equal(request(now+86400000,pending), undefined);
  selectConsumptionTimeRange('custom',{customStartMs:now-3600000,customEndMs:now});
  const custom = request(now,ready);
  assert.equal(request(now,pending), custom);
  selectConsumptionTimeRange('custom',{customStartMs:now-7200000,customEndMs:now});
  assert.equal(request(now,pending), undefined);
  selectConsumptionTimeRange('today');
});

test('a restricted edge immediately clears the cached custom range and its export data',()=>{
  acceptThread(snapshot);
  selectConsumptionTimeRange('custom',{customStartMs:now-77*3600000,customEndMs:now});
  const req=usageRequest(telemetryStore.getState(),now);
  const ready={data:{buckets:[]}}, denied={data:{accessRequests:[{}]}}, pending={isPending:true};
  const send=results=>{
    acceptUsage('local',req,combineUsage(results));
    return telemetryStore.getState().telemetry;
  };
  assert.ok(send([ready,ready,ready]).consumption);
  assert.ok(send([pending,ready,ready]).consumption);
  const blocked=send([pending,denied,ready]);
  assert.equal(blocked.usageState,'restricted');
  assert.equal(blocked.consumption,undefined);
  assert.equal(blocked.modelBreakdown,undefined);
  assert.equal(send([pending,ready,ready]).consumption,undefined);
  selectConsumptionTimeRange('today');
});

test('entirely unpriced usage stays unknown in exports',()=>{
  const {consumption,modelBreakdown}=aggregate({buckets:[{day:today.input.sinceDay,hourStart:today.input.sinceTime,
    records:1,unpricedRecords:1,provider:'other',model:'other',totals:{outputTokens:5}}]},today);
  assert.match(buildConsumptionMarkdownReport(consumption,modelBreakdown),/(?:预估费用|Est\. Cost)\*\*: —/);
});

test('a late empty snapshot cannot erase a selected projection or mix the host context into it',()=>{
  const directory=threadDirectory([{id:'A',status:'idle'},{id:'B',status:'running'}],{B:{stepCount:3}});
  acceptThread({...snapshot,directory});
  selectConversation('B');
  const read=()=>telemetryStore.getState().telemetry.activeConversation;
  assert.equal(read().loading,true);
  const selected={threadId:'B',thread:{...directory.get('B'),id:'B'},projection:{thread:{id:'B'},
    providerTurns:[{...turn,tokenUsage:null,turnTokenUsage:{...usage,outputTokens:400}}]}};
  acceptThread({...snapshot,directory,selected});
  assert.equal(read().totalTokens,1400);
  assert.equal(read().contextUsedPct,null);
  assert.equal(read().isRunning,true);
  acceptThread({...snapshot,directory,selected:{threadId:'B'}});
  assert.equal(read().totalTokens,1400);
  selectConversation('');
  assert.equal(read().totalTokens,1100);
});
