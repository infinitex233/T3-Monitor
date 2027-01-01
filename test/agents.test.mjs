import test from 'node:test';
import assert from 'node:assert/strict';
import { MEASUREMENT_VERSION } from '../trajectory-metrics.mjs';
import { childSnapshotReady, conversation, subagentRows, threadDirectory } from '../src/telemetry.js';
import { acceptThread, resolveScopedConversation, telemetryStore } from '../src/store/telemetryStore.js';
import { nativeHistory } from '../src/native.js';
import { buildCapsuleSlotContext } from '../src/components/widgets/CapsuleBarWidget.js';
import { activityModelName } from '../src/components/widgets/LiveActivityWidget.js';
import { resolveCapsuleMetricPresentation, resolveOverviewMetricCell } from '../src/registries/metricRegistry.js';
import { i18nStore, setI18nLanguage } from '../src/i18n/index.js';
import { buildStepsMarkdownReport, buildStepsXlsx } from '../src/core/reportExporter.js';

const task={id:'task',childThreadId:'child',threadId:'root',startedAt:100,status:'running'};
const shell={id:'child',lineage:{relationshipToParent:'subagent',parentThreadId:'root'}};
const detail=(id,subagents=[])=>({thread:{id},subagents,providerTurns:[{id:'t',status:'completed',
  startedAt:100,tokenUsage:{usedTokens:300,maxTokens:1000}}]});
function row(at,rate,ttft,cache=0) {
  return {modelKey:'auto/gpt-6.3-astra',source:'codex',createdAtMs:at,inputTokens:100-cache,
    cacheReadTokens:cache,outputTokens:rate*5,totalDurationSec:5+ttft,totalTokPerSec:rate,
    measurementVersion:MEASUREMENT_VERSION,nativeTtftSec:ttft,speedSampleEligible:true,isComplete:true};
}

test('activity uses compact names and recorded effort without inferring an unknown child model',()=>{
  const selection={model:'auto/gpt-6.3-astra',options:[{id:'reasoningEffort',value:'high'}]};
  const parent={isRunning:true,modelSelection:selection};
  assert.equal(activityModelName(parent),'6.3-astra high');
  const child=subagentRows(detail('root',[{...task,executedModel:'gemini-helium-xhigh'}]))[0];
  assert.equal(activityModelName(child),'helium xhigh');
  assert.equal(activityModelName(subagentRows(detail('root',[task]))[0]),'');
  const step={status:'running',modelShort:'6.3-astra xhigh',createdAtMs:200};
  assert.equal(activityModelName({...parent,recentSteps:[step]}),'6.3-astra xhigh');
  assert.equal(activityModelName({...parent,startedAtMs:300,recentSteps:[step]}),'6.3-astra high');
  const directory=threadDirectory([{id:'root'},{...shell,status:'running',modelSelection:selection}]);
  assert.equal(activityModelName(directory.get('root').subagents[0]),'6.3-astra high');
  const active=threadDirectory([{id:'root'},{...shell,status:'running',activityRunStartedAt:101}]);
  const pending=detail('root',[{...task,status:'pending',model:'gemini-helium-xhigh'}]);
  assert.equal(activityModelName(subagentRows(pending,active)[0]),'helium xhigh');
});

test('AGY scopes combine each child once, preserve step keys and keep independent contexts',()=>{
  const projection=detail('root',[{...task,id:'prior',startedAt:10,status:'completed'},task]);
  const children=subagentRows(projection);
  assert.equal(children.length,1);
  const requests={t:[row(200,50,2),row(400,100,3)]};
  Object.assign(children[0],{projection:detail('child'),requests});
  const snapshot={threadId:'root',projection,context:{usedTokens:100,maxTokens:1000},
    requests:{t:[row(300,20,1,90)]},children};
  const activeConversation=conversation(snapshot,1000);
  const view=resolveScopedConversation({activeConversation},'all','main',true);
  const a=view.aggregated;
  assert.equal(activeConversation.stepCount,1);
  assert.equal(activeConversation.totalStepsAllAgents,3);
  assert.equal(view.subagents[0].stepCount,2);
  assert.equal(view.ctxAgent.context.totalTokens,100);
  assert.equal(a.stepCount,3);
  assert.equal(a.totalTokens,1150);
  assert.equal(a.sessionCacheHitPct,30);
  assert.equal(a.avgTokPerSec,50);
  assert.equal(a.ttftSummary.avgSec,2);
  assert.equal(a.sessionCostUsd,view.mainAgent.sessionCostUsd+view.subagents[0].sessionCostUsd);
  assert.equal(a.isRunning,true);
  assert.equal(a.activeAgentId,'child');
  assert.deepEqual(a.recentSteps.map(s=>[s.agentId,s.stepIndex,s.isSubagent]),
    [['child',2,true],['main',1,false],['child',1,true]]);
  assert.equal(resolveScopedConversation({activeConversation},'child','main',true).scopedConv.stepCount,2);
  assert.equal(resolveScopedConversation({activeConversation},'all','child').ctxAgent.context.totalTokens,300);
  children[0]={...children[0],isRunning:false,projection:undefined,requests:{...requests,$turns:detail('child').providerTurns}};
  const done=conversation(snapshot);
  assert.equal(done.aggregated.isRunning,false);
  assert.equal(done.totalStepCount,3);
  assert.equal(done.aggregated.sessionCostUsd,a.sessionCostUsd);
  assert.equal(done.aggregated.activeAgentId,'child');
  const refresh=conversation(snapshot);
  assert.equal(refresh.subagents[0].recentSteps,done.subagents[0].recentSteps);
  assert.equal(refresh.aggregated.avgTokPerSec,a.avgTokPerSec);
  children[0].requests={...children[0].requests,t:[...requests.t,row(500,60,1)]};
  assert.equal(conversation(snapshot).totalStepCount,4);
});

test('unopened children restore the same requests independently and never override a rollback',()=>{
  const requests={t:[row(100,50,1),row(300,80,2)],$turns:detail('child').providerTurns};
  const snapshot={threadId:'child',requests};
  const child=conversation(snapshot);
  assert.equal(child.loading,false);
  assert.equal(child.stepCount,2);
  assert.equal(child.recentSteps[0].agentId,'main');
  const projection={thread:{id:'child'},runs:[{id:'r',status:'rolled_back'}],providerTurns:[]};
  assert.equal(conversation({...snapshot,projection}).stepCount,0);
});

test('shell links fill missing history but never include side chats, forks, rolled back tasks or unrelated children',()=>{
  const directory=threadDirectory([{id:'root',status:'idle'}, {...shell,status:'running'},
    {...shell,id:'gone',archivedAt:'yesterday'},{...shell,id:'side',lineage:{...shell.lineage,sideChat:true}},
    {...shell,id:'fork',lineage:{...shell.lineage,relationshipToParent:'fork'}},
    {...shell,id:'orphan',lineage:{...shell.lineage,parentThreadId:'other'}}],{root:{stepCount:1},child:{stepCount:9}});
  assert.deepEqual(directory.get('root').memberCascadeIds,['child']);
  assert.equal(directory.get('root').totalStepCount,10);
  const projection=detail('root',[{...task,childThreadId:'orphan'}]);
  assert.deepEqual(subagentRows(projection,directory).map(a=>a.agentId),['child']);
  assert.deepEqual(subagentRows({...projection,subagents:[{...task,runId:'r'}],
    runs:[{id:'r',status:'rolled_back'}]},directory),[]);
  acceptThread({threadId:'root',environmentId:'local',projection,directory});
  const {runningConversations,activeConversation}=telemetryStore.getState().telemetry;
  assert.equal(runningConversations.length,1);
  assert.equal(runningConversations[0].cascadeId,'root');
  assert.equal(runningConversations[0].subagents[0].stepCount,9);
  assert.equal(activeConversation.aggregated.sessionCostUsd,null);
});

const bill=(id,startedAt)=>({id,startedAt,status:'completed',model:'gpt-6.3-astra',
  turnTokenUsage:{usageStatus:'complete',inputTokens:100,cachedInputTokens:0,outputTokens:50}});
const childHost=providerTurns=>({thread:{id:'child'},providerTurns});

test('retry aliases use live final counters and filter rollbacks per attempt before deduplication',()=>{
  const a={...bill('a',100),runId:'one',duplicateIds:['b']};
  const b={...bill('b',200),runId:'two',turnTokenUsage:{...a.turnTokenUsage,outputTokens:150}};
  const requests={$turns:[a],a:[row(100,10,1)]};
  const read=(projection,stepCount=1)=>conversation({thread:{id:'child',stepCount},projection,requests});
  const host=childHost([b]);
  assert.equal(childSnapshotReady(host,[a]),false);
  for (const visible of [[b],[a,b],[b,a]]) {
    const result=read(childHost(visible));
    assert.equal(result.totalTokens,250);
    assert.equal(result.stepCount,1);
    assert.equal(result.recentSteps[0].granularity,'turn');
    assert.equal(result.recentSteps[0].turnId,'b');
    assert.equal(result.avgTokPerSec,null);
  }
  for (const [id,expected] of [['one',250],['two',150]]) {
    const rolled={...host,runs:[{id,status:'rolled_back'}]};
    assert.equal(read(rolled).totalTokens,expected);
    assert.equal(read(rolled).incomplete,false);
    assert.equal(read(rolled,2).incomplete,true);
  }
  const matched=read(childHost([{...b,turnTokenUsage:a.turnTokenUsage}]));
  assert.equal(matched.totalTokens,150);
  assert.equal(matched.recentSteps[0].granularity,'request');
  assert.equal(matched.recentSteps[0].turnId,'b');
  assert.equal(matched.ttftSummary.sampleCount,1);
  assert.equal(read(childHost([{...b,promptDropped:true}])).totalTokens,150);
});

test('a paged-out retry survives rollback of the newer attempt in a reused child',()=>{
  const earlier={...bill('a',100),runOrdinal:1,runId:'ra',ledgerId:'b'};
  const later={...bill('b',200),runOrdinal:2,runId:'rb',delegatedTaskId:'next',
    turnTokenUsage:{...earlier.turnTokenUsage,outputTokens:150}};
  const tasks=[{...task,id:'first',runId:'r1',status:'completed'},
    {...task,id:'next',runId:'r2',startedAt:200,status:'completed'}];
  const requests={$turns:[later,earlier],b:[row(200,30,2)]};
  for (const [runId,expected] of [['r2',150],['r1',250]]) {
    const projection={...detail('root',tasks),runs:[{id:runId,status:'rolled_back'}]};
    const children=subagentRows(projection);
    Object.assign(children[0],{requests,stepCount:1});
    assert.equal(childSnapshotReady(null,requests.$turns,children[0]),true);
    const child=conversation({threadId:'root',projection,children}).subagents[0];
    assert.equal(child.incomplete,false);
    assert.equal(child.totalTokens,expected);
    assert.equal(child.stepCount,1);
    assert.equal(child.recentSteps[0].granularity,expected===150?'turn':'request');
    assert.ok(child.sessionCostUsd>0);
  }
});

test('live-only retries prefer the latest final bill in either order and respect distinct sessions',()=>{
  const a={...bill('a',100),providerThreadId:'p',nativeTurnRef:{nativeId:'native'}};
  const b={...a,id:'b',startedAt:200,turnTokenUsage:{...a.turnTokenUsage,outputTokens:150}};
  const session=nativeId=>({nativeThreadRef:{nativeId}});
  const read=turns=>conversation({threadId:'child',projection:childHost(turns)});
  for (const turns of [[a,b],[b,a],[a,{...b,...session('only')}],[{...a,...session('only')},b]]) {
    assert.equal(read(turns).totalTokens,250);
    assert.equal(read(turns).stepCount,1);
  }
  const other=read([{...a,...session('one')},{...b,...session('two')}]);
  assert.equal(other.totalTokens,400);
  assert.equal(other.stepCount,2);
  assert.equal(read([{...a,startedAt:null},{...b,startedAt:null}]).totalTokens,250);
});

test('closing waits for final turns, counters and rollbacks before switching to cold history',()=>{
  const a={...bill('a',100),runId:'one'},b={...bill('b',200),runId:'two'};
  const host=childHost([a,b]);
  assert.equal(childSnapshotReady(host,[a]),false);
  assert.equal(childSnapshotReady(host,[a,{...b,id:'wrong'}]),false);
  assert.equal(childSnapshotReady(host,[a,{...b,model:'unpriced'}]),false);
  assert.equal(childSnapshotReady(host,[a,{...b,status:'running'}]),false);
  assert.equal(childSnapshotReady(host,[a,{...b,turnTokenUsage:{...b.turnTokenUsage,outputTokens:0}}]),false);
  assert.equal(childSnapshotReady(host,[a,b]),true);
  const rolled={...childHost([a]),runs:[{id:'two',status:'rolled_back'}]};
  assert.equal(childSnapshotReady(rolled,[a,b]),false);
  assert.equal(childSnapshotReady(rolled,[a]),true);
  const read=projection=>conversation({threadId:'child',projection,requests:{$turns:[a,b]}});
  assert.equal(read(rolled).stepCount,1);
  assert.equal(read(childHost([{...b,promptDropped:true}])).stepCount,1);
  assert.equal(read(childHost([{...b,turnTokenUsage:{localCommand:true}}])).stepCount,1);
});

test('closing a child preserves the active provider window until local counters catch up',()=>{
  const turn={...bill('a',100),providerThreadId:'p',activeProviderThreadId:'p'};
  const contextUsage={usedTokens:150,maxTokens:1000};
  const host={thread:{id:'child',activeProviderThreadId:'p'},providerTurns:[turn],
    providerThreads:[{id:'p',contextUsage}]};
  assert.equal(childSnapshotReady(host,[turn]),false);
  assert.equal(childSnapshotReady(host,[{...turn,providerContext:{...contextUsage,usedTokens:100}}]),false);
  assert.equal(childSnapshotReady(host,[{...turn,providerContext:contextUsage}]),true);
  Object.assign(contextUsage,{inputTokens:100,outputTokens:50,cachedInputTokens:0});
  const local={...turn,providerContext:{...contextUsage}};
  for (const key of ['inputTokens','outputTokens','cachedInputTokens']) {
    assert.equal(childSnapshotReady(host,[{...local,providerContext:{...contextUsage,[key]:1}}]),false);
  }
  host.turnItems=[{item:{type:'compaction',status:'completed',completedAt:200,providerThreadId:'p'}}];
  assert.equal(childSnapshotReady(host,[local]),false);
  local.contextResetAt=200;
  assert.equal(childSnapshotReady(host,[local]),true);
  const requests={$turns:[local],a:[{...row(110,10,1),contextBreakdown:{userInputTokens:100}}]};
  assert.equal(conversation({threadId:'child',requests}).context.userInputTokens,undefined);
  requests.a[0].createdAtMs=210;
  assert.equal(conversation({threadId:'child',requests}).context.userInputTokens,100);
});

test('partial projection fills cold turns once, prefers host totals and flags unresolved gaps',()=>{
  const a=bill('a',100),b=bill('b',200);
  const child={...subagentRows(detail('root',[task]))[0],stepCount:2,
    requests:{$turns:[a,b]},projection:childHost([b])};
  const read=()=>conversation({threadId:'root',projection:{thread:{id:'root'},providerTurns:[bill('r',1)]},
    children:[child]});
  const all=read();
  assert.deepEqual(all.subagents[0].recentSteps.map(s=>s.turnId),['b','a']);
  assert.equal(all.aggregated.stepCount,3);
  assert.equal(all.aggregated.totalTokens,450);
  assert.equal(all.aggregated.sessionCostUsd,all.sessionCostUsd*3);
  child.projection=childHost([{...b,turnTokenUsage:{...b.turnTokenUsage,outputTokens:100}}]);
  assert.equal(read().aggregated.totalTokens,500);
  child.requests={};
  assert.equal(read().aggregated.sessionCostUsd,null);
  assert.equal(read().subagents[0].sessionCostUsd,null);
  assert.equal(read().aggregated.incomplete,true);
  const activeConversation=read();
  assert.equal(buildCapsuleSlotContext({activeConversation},{aggregated:activeConversation.aggregated}).sessionCost,null);
  child.projection.runs=[{id:'old',status:'rolled_back'}];
  assert.equal(read().aggregated.sessionCostUsd,null);
});

test('a restarted child outranks an older task, but stale directory activity does not',()=>{
  const projected=detail('root',[{...task,completedAt:200,status:'completed'}]);
  const directory=startedAt=>threadDirectory([{id:'root'}, {...shell,status:'running',activityRunStartedAt:startedAt}]);
  assert.equal(subagentRows(projected,directory(100))[0].isRunning,false);
  acceptThread({threadId:'root',environmentId:'restart',projection:projected,directory:directory(300)});
  const tel=telemetryStore.getState().telemetry;
  assert.equal(tel.runningConversations.length,1);
  assert.equal(tel.activeConversation.runningSubagentCount,1);
  assert.equal(tel.activeConversation.subagents[0].startedAtMs,300);
});

test('restarting a child without a model never shows the previous run as its model or role',()=>{
  const projection=detail('root',[{...task,executedModel:'gpt-6.3-astra',completedAt:200,status:'completed'}]);
  const directory=threadDirectory([{id:'root'},{...shell,status:'running',activityRunStartedAt:300}]);
  const children=subagentRows(projection,directory);
  children[0].requests={$turns:[bill('previous',110)]};
  const child=conversation({threadId:'root',projection,directory,children}).subagents[0];
  assert.equal(child.recentSteps.length,1);
  assert.equal(child.liveActivity.startedAtMs,300);
  assert.equal(child.liveActivity.signature,'running:300');
  assert.equal(child.role,undefined);
  assert.equal(activityModelName(child),'');
  assert.equal(activityModelName({...child,modelSelection:{model:'gemini-helium-xhigh'}}),'helium xhigh');
});

test('a new delegation takes precedence over stale directory selection and approvals',()=>{
  const projection=detail('root',[{...task,startedAt:300,model:'gemini-helium-xhigh'}]);
  const directory=threadDirectory([{id:'root'},{...shell,updatedAt:200,status:'running',
    activityRunStartedAt:100,pendingApprovalCount:1,modelSelection:{model:'auto/gpt-6.3-astra'}}]);
  const child=conversation({threadId:'root',projection,directory}).subagents[0];
  assert.equal(activityModelName(child),'helium xhigh');
  assert.equal(child.liveActivity.waitingApproval,false);
  assert.equal(child.liveActivity.startedAtMs,300);
});

test('child approval follows directory changes in both summary and detailed activity',()=>{
  const projection=detail('root',[task]);
  for (const pendingApprovalCount of [0,1,0]) {
    const directory=threadDirectory([{id:'root'},{...shell,status:'running',activityRunStartedAt:100,
      pendingApprovalCount,updatedAt:200}]);
    const summary=directory.get('root').subagents[0];
    const child=conversation({threadId:'root',projection,directory}).subagents[0];
    assert.equal(summary.liveActivity.waitingApproval,!!pendingApprovalCount);
    assert.equal(child.liveActivity.waitingApproval,!!pendingApprovalCount);
    assert.equal(child.liveActivity.signature,'running:100');
  }
});

test('explicit directory exclusions override a stale parent task and rollback clears the menu',()=>{
  for (const relationship of [{sideChat:true},{relationshipToParent:'fork'}]) {
    const directory=threadDirectory([{id:'root'},{...shell,lineage:{...shell.lineage,...relationship}}]);
    assert.deepEqual(subagentRows(detail('root',[task]),directory),[]);
  }
  const directory=threadDirectory([{id:'root'},shell,{id:'elsewhere'}],{root:{stepCount:1},child:{stepCount:3}});
  const projection={...detail('root',[{...task,runId:'r'}]),runs:[{id:'r',status:'rolled_back'}]};
  acceptThread({threadId:'root',environmentId:'rollback',projection,directory});
  const row=telemetryStore.getState().telemetry.conversations.find(c=>c.cascadeId==='root');
  assert.equal(row.subagentCount,0);
  assert.equal(row.totalStepCount,1);
  assert.deepEqual(row.subagents,[]);
  acceptThread({threadId:'elsewhere',environmentId:'rollback',projection:detail('elsewhere'),directory});
  const previous=telemetryStore.getState().telemetry.conversations.find(c=>c.cascadeId==='root');
  assert.equal(previous.subagentCount,0);
  assert.equal(previous.totalStepCount,1);
});

test('reused child only loses turns linked to a rolled-back delegation',()=>{
  const tasks=[{...task,id:'first',runId:'r1'},{...task,id:'next',runId:'r2',startedAt:200}];
  const requests={$turns:[{...bill('a',1),runOrdinal:1},{...bill('b',2),runOrdinal:2,delegatedTaskId:'next'}]};
  for (const [id,kept] of [['r1','b'],['r2','a']]) {
    const projection={...detail('root',tasks),runs:[{id,status:'rolled_back'}]};
    const children=subagentRows(projection);
    children[0].requests=requests;
    const view=conversation({threadId:'root',projection,children});
    assert.deepEqual(view.subagents[0].recentSteps.map(s=>s.turnId),[kept]);
    assert.equal(view.totalStepCount,2);
  }
});

test('a mixed rollback rejects legacy snapshots, keeps indexed gaps and filters known tasks',()=>{
  const tasks=[{...task,id:'first',runId:'r1'},{...task,id:'next',runId:'r2',startedAt:200}];
  const projection={...detail('root',tasks),runs:[{id:'r2',status:'rolled_back'}]};
  const directory=threadDirectory([{id:'root'},shell],{child:{stepCount:3}});
  const children=subagentRows(projection,directory);
  const a=bill('a',1),b=bill('b',2);
  const linked=[{...a,runOrdinal:1},{...b,runOrdinal:2,delegatedTaskId:'next'}];
  const host=childHost(linked);
  assert.equal(childSnapshotReady(host,[a,b],children[0]),false);
  assert.equal(childSnapshotReady(null,[a,b],children[0]),false);
  assert.equal(childSnapshotReady(host,linked,children[0]),true);
  const read=()=>conversation({threadId:'root',projection,directory,children});
  children[0].projection=host;
  assert.equal(read().subagents[0].recentSteps.length,1);
  assert.equal(read().subagents[0].incomplete,true);
  assert.equal(read().aggregated.sessionCostUsd,null);
  children[0].requests={$turns:linked};
  assert.equal(read().subagents[0].recentSteps.length,1);
  assert.equal(read().subagents[0].stepCount,2);
  assert.equal(read().subagents[0].incomplete,true);
  assert.equal(read().subagents[0].sessionCostUsd,null);
  children[0].stepCount=2;
  assert.equal(read().subagents[0].incomplete,false);
  assert.ok(read().subagents[0].sessionCostUsd>0);
  children[0].requests={$turns:[a,b]};
  children[0].projection=undefined;
  assert.equal(read().subagents[0].recentSteps.length,0);
  assert.equal(read().subagents[0].sessionCostUsd,null);
});

test('the current route checks the main index and counts a rejected native batch as one turn',()=>{
  const a=bill('a',1);
  const snapshot={threadId:'root',projection:{thread:{id:'root'},providerTurns:[a]},
    directory:threadDirectory([{id:'root'}],{root:{stepCount:3}}),
    children:[{...subagentRows(detail('root',[task]))[0],requests:{$turns:[bill('b',2)]}}]};
  const partial=conversation(snapshot);
  assert.equal(partial.stepCount,3);
  assert.equal(partial.aggregated.incomplete,true);
  assert.equal(partial.aggregated.sessionCostUsd,null);
  snapshot.directory=threadDirectory([{id:'root'}],{root:{stepCount:2}});
  snapshot.requests={a:[row(100,50,1),row(200,40,1)]};
  const folded=conversation(snapshot);
  assert.equal(folded.stepCount,1);
  assert.equal(folded.recentSteps[0].granularity,'turn');
  assert.equal(folded.totalStepCount,2);
  assert.equal(folded.aggregated.incomplete,false);
  assert.ok(folded.aggregated.sessionCostUsd>0);
});

test('a paged 21-turn parent restores all four metrics alongside a reused child',()=>{
  const turns=Array.from({length:21},(_,i)=>({id:'p'+i,status:'completed',startedAt:1000+i*100,
    providerThreadId:'pt',runId:'run'+i,turnTokenUsage:{usageStatus:'complete',
      inputTokens:200,cachedInputTokens:i<10?160:40,outputTokens:i<10?200:800}}));
  const requests={$turns:turns};
  for (const [i,t] of turns.entries()) requests[t.id]=[0,1].map(j=>({
    ...row(t.startedAt+j,i<10?20:80,i<10?1:3,i<10?80:20),speedSampleEligible:i<19}));
  const root={id:'root',activeProviderThreadId:'pt'};
  const projection={thread:root,providerTurns:turns.slice(-11),subagents:[
    {...task,status:'completed'},{...task,id:'reuse',startedAt:200,status:'completed'}]};
  const directory=threadDirectory([root,shell],{root:{stepCount:42},child:{stepCount:1}});
  const children=subagentRows(projection,directory);
  children[0].requests={$turns:[{id:'c',status:'completed',startedAt:50}],c:[row(50,60,5,50)]};
  const read=()=>conversation({threadId:'root',projection,requests,directory,children});
  const restored=read();
  assert.equal(restored.recentSteps.length,42);
  assert.equal(restored.subagentCount,1);
  assert.equal(restored.aggregated.stepCount,43);
  assert.equal(restored.aggregated.incomplete,false);
  assert.equal(restored.aggregated.avgTokPerSec,20);
  assert.equal(restored.aggregated.ttftSummary.avgSec,(20+66+5)/43);
  assert.equal(restored.aggregated.sessionCacheHitPct,2090*100/4300);
  assert.ok(restored.aggregated.sessionCostUsd>0);
  projection.providerTurns=turns;
  assert.deepEqual(read().aggregated,restored.aggregated);
  projection.providerTurns=turns.slice(-1);
  projection.runs=[{id:'run0',status:'rolled_back'}];
  const after=read();
  assert.equal(after.aggregated.stepCount,41);
  assert.equal(after.aggregated.incomplete,false);
  assert.ok(after.aggregated.sessionCostUsd<restored.aggregated.sessionCostUsd);
  assert.equal(after.aggregated.ttftSummary.sampleCount,41);
  assert.ok(!after.recentSteps.some(r=>r.turnId==='p0'));
});

test('a real gap hides session metrics together while retaining detail and the known subtotal',()=>{
  const projection=detail('root');
  const snapshot={threadId:'root',projection,requests:{t:[row(100,50,2,30)]},
    directory:threadDirectory([{id:'root'}],{root:{stepCount:2}})};
  const partial=conversation(snapshot);
  assert.equal(partial.incomplete,true);
  assert.equal(partial.avgTokPerSec,null);
  assert.equal(partial.ttftSummary.avgSec,null);
  assert.equal(partial.sessionCacheHitPct,null);
  assert.equal(partial.sessionCostUsd,null);
  assert.equal(partial.partialCostUsd,null);
  assert.equal(partial.partialCacheHitPct,null);
  assert.equal(partial.latestTokPerSec,50);
  assert.equal(partial.latestTtftSec,2);
  assert.equal(partial.latestCacheHitPct,30);
  assert.ok(partial.costUsd>0);
  const withChild=conversation({...snapshot,children:[{cascadeId:'child',agentId:'child',
    requests:{$turns:[bill('c',1)]}}]});
  assert.equal(withChild.aggregated.avgTokPerSec,null);
  assert.equal(withChild.aggregated.ttftSummary.avgSec,null);
  snapshot.requests.$turns=[bill('old',1),...projection.providerTurns];
  assert.equal(conversation({...snapshot,historyPending:true}).incomplete,true);
  const ready=conversation(snapshot);
  assert.equal(ready.incomplete,false);
  assert.equal(ready.avgTokPerSec,50);
  assert.equal(ready.ttftSummary.avgSec,2);
  assert.equal(ready.sessionCacheHitPct,15);
  assert.ok(ready.sessionCostUsd>partial.costUsd);
});

test('a child missing input counters preserves the known family cache rate and priced subtotal',()=>{
  const snapshot={threadId:'root',projection:detail('root'),requests:{t:[row(100,50,2,30)]},
    children:[{cascadeId:'child',agentId:'child',requests:{$turns:[{id:'c',status:'completed',
      turnTokenUsage:{usageStatus:'partial',outputTokens:10}}]}}]};
  const {aggregated,sessionCacheHitPct}=conversation(snapshot);
  assert.equal(sessionCacheHitPct,30);
  assert.equal(aggregated.incomplete,false);
  assert.equal(aggregated.sessionCacheHitPct,null);
  assert.equal(aggregated.sessionCostUsd,null);
  assert.equal(aggregated.sessionUnpricedCalls,1);
  assert.equal(aggregated.partialCacheHitPct,30);
  assert.equal(aggregated.partialCostUsd,aggregated.costUsd);
  assert.ok(aggregated.costUsd>0);
  assert.equal(aggregated.avgTokPerSec,50);
  assert.equal(aggregated.ttftSummary.avgSec,2);
});

test('one failed child in ten keeps weighted cache coverage and priced records across views',t=>{
  const language=i18nStore.getState().language;
  t.after(()=>setI18nLanguage(language));
  setI18nLanguage('en-US');
  const children=Array.from({length:10},(_,i)=>({
    agentId:'c'+i,cascadeId:'c'+i,index:i+1,requests:{$turns:[i===4
      ? {id:'bad',status:'failed',turnTokenUsage:{usageStatus:'unavailable'}}
      : bill('ok',i+1)]},
  }));
  const main=bill('main',12);
  main.turnTokenUsage={...main.turnTokenUsage,inputTokens:900,cachedInputTokens:810};
  const snapshot={threadId:'root',requests:{$turns:[main]},children};
  const activeConversation=conversation(snapshot);
  const {aggregated:active,subagents}=activeConversation;
  assert.equal(active.calls,11);
  assert.equal(active.partialCacheHitPct,45);
  assert.equal(active.partialCostUsd,active.costUsd);
  assert.equal(active.sessionUnpricedCalls,1);
  assert.equal(active.missingCacheCalls,1);
  assert.equal(resolveOverviewMetricCell('avg_cache',{active}).valueText,'45%');
  assert.equal(resolveOverviewMetricCell('session_cost',{active}).summaryLabel,'Cost subtotal');
  for(const key of ['avg_cache','session_cost'])
    assert.equal(resolveOverviewMetricCell(key,{active:subagents[4]}).valueText,'—');
  const slot=buildCapsuleSlotContext({activeConversation},{aggregated:active});
  assert.match(resolveCapsuleMetricPresentation('session_cost',slot,100).text,/^\$.*\+\?$/);
  const rows=resolveScopedConversation({activeConversation},'all','main',true).aggregated.recentSteps;
  for(const locale of ['zh-CN','en-US']){
    setI18nLanguage(locale);
    const md=buildStepsMarkdownReport(rows,{locale});
    const xml=Buffer.from(buildStepsXlsx(rows,{locale})).toString('utf8');
    for(const report of [md,xml]){
      assert.ok(report.includes(locale==='en-US'?'45.0% (partial)':'45.0%（部分）'));
      assert.match(report,/\$[\d.]+ \+ \?/);
    }
  }
  children[4].requests={$turns:[bill('bad',5)]};
  const ready=conversation(snapshot).aggregated;
  assert.equal(ready.partialCacheHitPct,null);
  assert.equal(ready.partialCostUsd,null);
  assert.equal(ready.sessionCacheHitPct,810*100/1900);
  assert.ok(ready.sessionCostUsd>active.partialCostUsd);
});

test('missing or invalid cache data cannot dilute a real zero hit rate or erase a priced zero',t=>{
  const language=i18nStore.getState().language;
  t.after(()=>setI18nLanguage(language));
  setI18nLanguage('zh-CN');
  const first=bill('zero',1);
  const invalid=bill('bad',2);
  invalid.turnTokenUsage.cachedInputTokens=101;
  const active=conversation({threadId:'root',requests:{$turns:[first,invalid]}});
  assert.equal(active.partialCacheHitPct,0);
  assert.equal(active.knownPromptTokens,100);
  assert.equal(active.recentSteps[0].cacheHitPct,null);
  assert.equal(active.recentSteps[0].cacheReadTokens,null);
  assert.equal(active.recentSteps[0].inputTokens,null);
  assert.equal(active.unclassifiedInputTokens,100);
  assert.equal(active.inputTokens,100);
  assert.equal(active.cacheReadTokens,0);
  assert.equal(active.totalTokens,300);
  const md=buildStepsMarkdownReport(active.recentSteps,{locale:'en-US'});
  assert.match(md,/300 \(Fresh input 100 \/ Cache 0 · 0% \(partial\) \/ Unclassified input 100 \/ Output 100\)/);
  const xml=Buffer.from(buildStepsXlsx(active.recentSteps,{locale:'en-US'})).toString('utf8');
  assert.match(xml,/Unclassified Input/);
  assert.doesNotMatch(xml,/<c r="[IJ]2"[^>]*><v>100<\/v>/);
  for (const [cell,value] of [['S2',100],['I4',100],['J4',0],['S4',100],['F3',300],['K3',100]])
    assert.match(xml,new RegExp('<c r="'+cell+'"[^>]*><v>'+value+'</v>'));
  assert.equal(resolveOverviewMetricCell('avg_cache',{active}).valueText,'0%');
  first.turnTokenUsage.inputTokens=first.turnTokenUsage.outputTokens=0;
  const zero=conversation({threadId:'root',requests:{$turns:[first,invalid]}});
  assert.equal(zero.partialCostUsd,0);
  assert.equal(zero.partialCacheHitPct,null);
  assert.equal(resolveOverviewMetricCell('avg_cache',{active:zero}).valueText,'—');
  assert.equal(resolveOverviewMetricCell('session_cost',{active:zero}).valueText,'$0.00');
});

test('a family larger than the former cache remains loaded and is released on navigation',async t=>{
  const {document,fetch}=globalThis;
  globalThis.document={hidden:false,addEventListener(){}};
  const ids=Array.from({length:18},(_,i)=>'child'+i);
  let selected=ids,reads=0;
  const index=Object.fromEntries(ids.map((id,i)=>[id,{ledger:i===0,child:i>0,native:i>1,revision:String(i)}]));
  globalThis.fetch=async url=>{
    if(String(url).includes('index.json')) return Response.json(index);
    reads++;
    return Response.json({$turns:detail('child').providerTurns});
  };
  const history=nativeHistory('env',()=>selected,()=>{});
  t.after(()=>{history.dispose();Object.assign(globalThis,{document,fetch});});
  await history.sync();await history.sync();
  assert.equal(reads,ids.length);
  assert.ok(ids.every(id=>history.records(id)?.$turns));
  selected=[ids[0]];
  await history.sync();
  assert.equal(history.records(ids[1]),undefined);
});
