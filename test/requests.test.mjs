import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { codexReader, agyRequest } from '../backend/requests.mjs';
import { magpieIndex, promptParts } from '../backend/magpie.mjs';
import { conversation } from '../src/telemetry.js';
import { contextWindow } from '../src/context.js';
import { buildCapsuleSlotContext } from '../src/components/widgets/CapsuleBarWidget.js';
import { MEASUREMENT_VERSION } from '../trajectory-metrics.mjs';

const start=Date.parse('2026-12-29T22:49:37.539+08:00');
const session='session-a';
const usage={input_tokens:100662,cached_input_tokens:98200,output_tokens:254,reasoning_output_tokens:12};
const provider={id:'t',status:'completed',startedAt:start,completedAt:start+9195,model:'auto/gpt-6.3-astra',
  turnTokenUsage:{usageStatus:'complete',inputTokens:100662,outputTokens:254,cachedInputTokens:98200}};
const indexRow={agent:'codex',native_session:session,t:new Date(start).toISOString(),response_id:'resp',
  status:200,in:2462,cache_read:98200,out:254,ttft_ms:6258,ms:9195,first_reasoning_ms:4063,flow_ms:2685,route_id:1};
const route={agent:'codex',session,id:1,responseId:'resp',status:200,prompt:{tokens:100662,counted:true,parts:[
  {kind:'system',tokens:13068},{kind:'tools',tokens:8157,items:[{tag:'mcp',tokens:2942}]},
  {kind:'skills',tokens:730},{kind:'files',tokens:18682},{kind:'results',tokens:46097},{kind:'chat',tokens:13928},
]}};
function reader() {
  const reader=codexReader();
  const send=(ms,p,type='event_msg')=>reader.read(JSON.stringify({timestamp:new Date(start+ms).toISOString(),
    ordinal:1,type,payload:{turn_id:'turn',...p}}));
  send(0,{type:'task_started'});
  const record=(ms,id,u)=>send(ms,{model:provider.model,response_id:id,usage:u},'token_usage_record');
  record(9195,'resp',usage);
  record(9196,'resp',usage);
  return {send,record,rows:match=>reader.requests('turn',session,match)};
}
const view=(rows,turn=provider,context)=>conversation({threadId:'A',requests:{t:rows},context,
  projection:{thread:{id:'A'},providerTurns:[turn]}},start+10000);

test('gateway TTFT stays separate from hidden reasoning onset and matches the native response',t=>{
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'t3-monitor-'));
  t.after(()=>fs.rmSync(tmp,{recursive:true,force:true}));
  fs.mkdirSync(path.join(tmp,'routing'));
  const log=path.join(tmp,'usage.jsonl');
  fs.writeFileSync(log,JSON.stringify(indexRow).slice(0,37));
  const idx=magpieIndex(tmp);
  const {rows}=reader();
  idx.refresh();
  assert.equal(rows(idx.match)[0].nativeTtftSec,null);
  fs.appendFileSync(log,JSON.stringify(indexRow).slice(37)+'\n');
  fs.writeFileSync(path.join(tmp,'routing','2026-12-29.jsonl.gz'),gzipSync(JSON.stringify(route)+'\n'));
  assert.ok(idx.refresh().has(session));
  const records=rows(idx.match);
  assert.equal(records.length,1);
  assert.equal(idx.match('other','resp',records[0]),undefined);
  assert.equal(idx.match(session,'resp',{...records[0],outputTokens:255}),undefined);
  assert.ok(!JSON.stringify(records).includes('session-a'));
  const c=view(records,provider,{usedTokens:100916,maxTokens:258400,inputTokens:100662,outputTokens:254});
  assert.equal(c.latestTtftSec,6.258);
  assert.equal(c.ttftSummary.avgSec,6.258);
  assert.equal(c.avgTokPerSec,c.latestTokPerSec);
  assert.equal(c.latestTokPerSec.toFixed(1),'49.5');
  assert.equal(c.totalTokens,100916);
  assert.equal(c.context.mcpToolsTokens,2942);
  assert.equal(c.context.systemToolsTokens,5215);
  assert.equal(c.context.assistantTokens,254);
  assert.equal(c.context.toolResultsTokens,46097);
  assert.equal(Object.entries(c.context).reduce((s,[k,v])=>s+(/Tokens$/.test(k)&&!['totalTokens','limitTokens'].includes(k)?v:0),0),100916);
  assert.equal(idx.refresh().size,0);
  assert.equal(promptParts({...route.prompt,tokens:1}),undefined);
  const fresh=contextWindow({usedTokens:103000,inputTokens:102000,cachedInputTokens:97000},records[0]);
  assert.equal(fresh.toolResultsTokens,undefined);
  assert.equal(fresh.freshPromptTokens,5000);
  assert.equal(fresh.assistantTokens,1000);
});

test('missing gateway, tool waits and short windows never manufacture first token samples',()=>{
  const {send,record,rows}=reader();
  send(70000,{type:'item_completed',item:{type:'CommandExecution'},completed_at_ms:start+70000});
  send(73600,{type:'item_completed',item:{type:'Reasoning'},started_at_ms:start+71500,completed_at_ms:start+73600});
  record(74000,'next',{...usage,output_tokens:100});
  record(74090,'short',usage);
  send(75000,{type:'task_complete',duration_ms:75000,time_to_first_token_ms:4000});
  const records=rows();
  assert.equal(records[0].nativeTtftSec,4);
  assert.equal(records[1].totalTokPerSec,40);
  assert.equal(records[1].nativeTtftSec,null);
  assert.equal(records[2].speedReason,'short_timing');
  const c=view(records,{...provider,turnTokenUsage:null});
  assert.equal(c.ttftSummary.sampleCount,1);
  assert.equal(c.latestTtftSec,null);
  assert.equal(buildCapsuleSlotContext({activeConversation:c}).ttft,null);
  assert.equal(c.latestTokPerSec,null);
  const stale=view(records);
  assert.equal(stale.stepCount,1);
  assert.equal(stale.recentSteps[0].granularity,'turn');
  assert.equal(stale.totalTokens,100916);
  assert.equal(stale.latestTtftSec,null);
});

test('AGY accounting tuples retain native context and use the shared speed median',()=>{
  const records=[20,50,90].map((speed,i)=>agyRequest(
    [i,start+i*6000,12,'gpt-6.3-astra','','','',null,null,400,600,speed*3,10,speed*3-10,
      4,speed,1,null,MEASUREMENT_VERSION,'private account'],
    {contextBreakdown:{userInputTokens:600,toolResultsTokens:400,messagesTokens:1000,totalTokens:1000},
      maxContextBudgetTokens:4000}));
  const c=view(records,{...provider,turnTokenUsage:null});
  assert.equal(c.avgTokPerSec,50);
  assert.equal(c.latestTokPerSec,90);
  assert.equal(c.latestTtftSec,1);
  assert.equal(c.context.toolResultsTokens,400);
  assert.equal(c.contextUsedPct,25);
  assert.equal(c.totalTokens,3480);
  assert.ok(!JSON.stringify(records).includes('private account'));
});
