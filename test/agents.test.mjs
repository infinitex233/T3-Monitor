import test from 'node:test';
import assert from 'node:assert/strict';
import { MEASUREMENT_VERSION } from '../trajectory-metrics.mjs';
import { conversation, subagentRows, threadDirectory } from '../src/telemetry.js';
import { acceptThread, resolveScopedConversation, telemetryStore } from '../src/store/telemetryStore.js';
import { nativeHistory } from '../src/native.js';

const task={id:'task',childThreadId:'child',threadId:'root',startedAt:100,status:'running'};
const shell={id:'child',lineage:{relationshipToParent:'subagent',parentThreadId:'root'}};
const detail=(id,subagents=[])=>({thread:{id},subagents,providerTurns:[{id:'t',status:'completed',
  startedAt:100,tokenUsage:{usedTokens:300,maxTokens:1000}}]});
function row(at,rate,ttft,cache=0) {
  return {modelKey:'auto/gpt-6.3-astra',source:'codex',createdAtMs:at,inputTokens:100-cache,
    cacheReadTokens:cache,outputTokens:rate*5,totalDurationSec:5+ttft,totalTokPerSec:rate,
    measurementVersion:MEASUREMENT_VERSION,nativeTtftSec:ttft,speedSampleEligible:true,isComplete:true};
}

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

test('a family larger than the former cache remains loaded and is released on navigation',async t=>{
  const {document,fetch}=globalThis;
  globalThis.document={hidden:false,addEventListener(){}};
  const ids=Array.from({length:18},(_,i)=>'child'+i);
  let selected=ids,reads=0;
  const index=Object.fromEntries(ids.map((id,i)=>[id,{child:true,native:i>0,revision:String(i)}]));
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
