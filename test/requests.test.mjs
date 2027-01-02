import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { codexReader, agyRequest, agyRequests } from '../backend/requests.mjs';
import { measurements } from '../backend/measurements.mjs';
import { listen,streamEvents } from '../backend/otel.mjs';
import { promptHistory } from '../backend/prompt.mjs';
import { conversation } from '../src/telemetry.js';
import { contextWindow } from '../src/context.js';
import { buildCapsuleSlotContext } from '../src/components/widgets/CapsuleBarWidget.js';
import { MEASUREMENT_VERSION } from '../trajectory-metrics.mjs';

const start=Date.parse('2026-12-29T22:49:37.539+08:00');
const session='session-a';
const usage={input_tokens:100662,cached_input_tokens:98200,output_tokens:254,reasoning_output_tokens:12};
const provider={id:'t',status:'completed',startedAt:start,completedAt:start+9195,model:'auto/gpt-6.3-astra',
  turnTokenUsage:{usageStatus:'complete',inputTokens:100662,outputTokens:254,cachedInputTokens:98200}};
function reader() {
  const reader=codexReader();
  const send=(ms,p,type='event_msg')=>reader.read(JSON.stringify({timestamp:new Date(start+ms).toISOString(),
    ordinal:1,type,payload:{turn_id:'turn',...p}}));
  send(0,{type:'task_started'});
  const record=(ms,id,u)=>send(ms,{model:provider.model,response_id:id,usage:u},'token_usage_record');
  record(9195,'resp',usage);
  record(9196,'resp',usage);
  return {send,record,rows:(match,old)=>reader.requests('turn',session,match,old)};
}
const view=(rows,turn=provider,context)=>conversation({threadId:'A',requests:{t:rows},context,
  projection:{thread:{id:'A'},providerTurns:[turn]}},start+10000);

test('effort follows the same turn and model and never leaks arbitrary context',()=>{
  const {send,record,rows}=reader();
  send(9300,{model:'gpt-6.3-astra',effort:'Extra High',instructions:'private'},'turn_context');
  record(9500,'second',usage);
  send(9600,{model:'gpt-6.2-astra',effort:'high'},'turn_context');
  record(9700,'third',usage);
  send(9800,{model:provider.model,effort:'private'},'turn_context');
  record(9900,'fourth',usage);
  assert.deepEqual(rows().map(r=>r.effort),[undefined,'xhigh',undefined,undefined]);
  assert.ok(!JSON.stringify(rows()).includes('private'));
});

function event(ms,kind,attrs={},id=session) {
  const fields={'event.name':kind==='request'?'codex.api_request':'codex.sse_event',
    'event.kind':kind,'event.timestamp':new Date(start+ms).toISOString(),'conversation.id':id,...attrs};
  return {attributes:Object.entries(fields).map(([key,v])=>({key,value:{stringValue:String(v)}}))};
}
const batch=(...logRecords)=>({resourceLogs:[{scopeLogs:[{logRecords}]}]});
const counts={input_token_count:100662,cached_token_count:98200,output_token_count:254};
const first=batch(event(1800,'request',{duration_ms:1800}),event(1900,'response.created'),
  event(2500,'response.output_item.added'),event(4063,'response.reasoning_summary_text.delta'));
const last=batch(event(6258,'response.output_text.delta'),event(8943,'response.output_text.delta'),
  event(9195,'response.completed'),event(9195,'response.completed',{...counts,ttft_ms:800}));

test('per-request measurements survive restart and reconcile the usage record',t=>{
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'t3-monitor-'));
  const file=path.join(tmp,'measurements.sqlite');
  const db=measurements(file);
  const ingest=streamEvents(db);
  ingest(first);
  const {rows}=reader();
  assert.equal(rows(db.match)[0].nativeTtftSec,null);
  ingest(last);
  assert.equal(db.changes().size,1);
  ingest(first);ingest(last);
  assert.equal(db.changes().size,0);
  db.close();
  const idx=measurements(file);
  t.after(()=>{idx.close();fs.rmSync(tmp,{recursive:true,force:true});});
  const records=rows(idx.match);
  assert.equal(records.length,1);
  const r={...records[0],end:start+9195};
  assert.equal(idx.match('other',r),undefined);
  assert.equal(idx.match(session,{...r,outputTokens:255}),undefined);
  assert.equal(idx.match(session,{...r,end:start+20000}),undefined);
  assert.ok(!JSON.stringify(records).includes('session-a'));
  const c=view(records,provider,{usedTokens:100916,maxTokens:258400,inputTokens:100662,outputTokens:254});
  assert.equal(c.latestTtftSec,6.258);
  assert.equal(c.ttftSummary.avgSec,6.258);
  assert.equal(c.avgTokPerSec,c.latestTokPerSec);
  assert.equal(c.latestTokPerSec.toFixed(1),'49.5');
  assert.equal(c.totalTokens,100916);
  assert.equal(rows(undefined,records)[0].ttftSource,'history');
  assert.equal(rows(undefined,[{...r,outputTokens:251}])[0].nativeTtftSec,null);
});

test('loopback endpoint rejects unrelated posts, handles retries, isolates sessions and omits hidden tokens',async t=>{
  const db=measurements(':memory:');
  const server=listen(db,{port:0,route:'/inbox'});
  await once(server,'listening');
  t.after(()=>{server.close();db.close();});
  const post=(route,body,extra={})=>fetch('http://127.0.0.1:'+server.address().port+route,
    {method:'POST',headers:{'Content-Type':'application/json',...extra},body:JSON.stringify(body)});
  assert.equal((await post('/other',first)).status,404);
  assert.equal((await post('/inbox',first,{Origin:'https://example.invalid'})).status,404);
  assert.equal((await post('/inbox',first)).status,200);
  const end=batch(event(2000,'request',{duration_ms:500}),event(2400,'response.output_item.added'),
    event(2600,'response.output_text.delta',{},'other'),event(3000,'response.function_call_arguments.delta'),
    event(9195,'response.completed',counts));
  assert.equal((await post('/inbox',end)).status,200);
  const [r]=reader().rows(db.match);
  assert.equal(r.nativeTtftSec,1.5);
  assert.equal(r.outputTokens,254);
  assert.equal(r.decodeTokens,242);
  assert.equal(view([r]).latestTokPerSec.toFixed(1),(242/6.195).toFixed(1));
});

test('context counts reset at compaction and exclude the current answer',()=>{
  const p=promptHistory();
  p.observe('session_meta',{base_instructions:{text:'system prompt'}});
  p.observe('world_state',{state:{tools:{mcp__demo:'mcp tool',web:'web tool'}}});
  p.observe('response_item',{type:'function_call_output',output:'very private'});
  p.observe('response_item',{type:'message',role:'assistant',content:[{text:'answer'}]});
  const mix=p.snapshot(100662);
  assert.ok(mix.systemToolsTokens && mix.mcpToolsTokens && mix.toolResultsTokens);
  assert.equal(mix.chatTokens,undefined);
  assert.equal(Object.values(mix).reduce((a,b)=>a+b,0),100662);
  assert.ok(p.snapshot(300).chatTokens>0);
  assert.equal(JSON.stringify(mix).includes('private'),false);
  const record={...reader().rows()[0],contextBreakdown:mix};
  assert.equal(view([record]).context.assistantTokens,254);
  const fresh=contextWindow({usedTokens:103000,inputTokens:102000,cachedInputTokens:97000},[record]);
  assert.equal(fresh.toolResultsTokens,undefined);
  assert.equal(fresh.unclassifiedTokens,102000);
  assert.equal(fresh.freshPromptTokens,undefined);
  p.observe('compacted',{replacement_history:[{type:'message',role:'user',content:'short'}]});
  const after=p.snapshot(9);
  assert.equal(after.toolResultsTokens,undefined);
  assert.equal(Object.values(after).reduce((a,b)=>a+b,0),9);
});

const liveTurn={...provider,status:'running',completedAt:null,turnTokenUsage:null,providerThreadId:'local'};
const before={...reader().rows()[0],contextBreakdown:{toolResultsTokens:90000,chatTokens:10662}};
const after={...before,createdAtMs:start+10000,inputTokens:5000,cacheReadTokens:97000,outputTokens:1000,
  contextBreakdown:{toolResultsTokens:91000,chatTokens:11000}};
const hostWindow=r=>({inputTokens:r.inputTokens+r.cacheReadTokens,cachedInputTokens:r.cacheReadTokens,
  outputTokens:r.outputTokens,usedTokens:r.inputTokens+r.cacheReadTokens+r.outputTokens,maxTokens:200000});

test('live context keeps content categories through either ordering of host and native updates',()=>{
  const host=hostWindow(after);
  const limits=[{...before,limitTokens:150000},{...after,limitTokens:250000}];
  const earlier={...hostWindow(before),maxTokens:undefined};
  assert.equal(contextWindow(earlier,limits).limitTokens,150000);
  assert.equal(contextWindow(earlier,limits.slice(1)).limitTokens,undefined);
  assert.equal(contextWindow(host,limits).limitTokens,200000);
  const c=view([before],liveTurn,host);
  assert.deepEqual(c.context,{...before.contextBreakdown,totalTokens:103000,limitTokens:200000,
    assistantTokens:1000,pendingTokens:1338,source:'localEstimate'});
  assert.equal(c.contextUsedPct,51.5);
  assert.equal(c.totalTokens,100916);
  assert.equal(c.cacheReadTokens,98200);
  const final={...provider,turnTokenUsage:{usageStatus:'complete',inputTokens:202662,outputTokens:1254}};
  const late=view([before],final,host);
  assert.deepEqual(late.context,c.context);
  assert.equal(late.recentSteps[0].granularity,'turn');
  assert.equal(late.totalTokens,203916);
  assert.equal(view([before,after],final,host).context.pendingTokens,undefined);
  for (const r of [before,after]) {
    const synced=view([before,after],liveTurn,hostWindow(r)).context;
    assert.deepEqual(synced,{...r.contextBreakdown,assistantTokens:r.outputTokens,
      totalTokens:hostWindow(r).usedTokens,limitTokens:200000,source:'localEstimate'});
  }
});

test('context never carries pending categories across resets, invalid measurements or provider switches',()=>{
  const host=hostWindow(after);
  const projection={thread:{id:'A',activeProviderThreadId:'local'},providerTurns:[liveTurn]};
  const snapshot={threadId:'A',requests:{t:[before]},projection,context:host};
  const reset={item:{type:'compaction',status:'completed',completedAt:start+9500,providerThreadId:'local'}};
  for(const c of [
    view([after],liveTurn,hostWindow(before)),
    view([before],liveTurn,{...hostWindow(before),cachedInputTokens:20000}),
    view([{...before,contextBreakdown:{chatTokens:1}}],liveTurn,host),
    view([],liveTurn,host),
    conversation({...snapshot,projection:{...projection,turnItems:[reset]}}),
    conversation({...snapshot,projection:{...projection,thread:{id:'A',activeProviderThreadId:'other'}}}),
    conversation({...snapshot,projection:{...projection,providerTurns:[{...liveTurn,promptDropped:true}]}}),
  ]) {
    assert.equal(c.context.toolResultsTokens,undefined);
    assert.equal(c.context.pendingTokens,undefined);
    assert.equal(c.context.cachedPromptTokens,undefined);
    assert.equal(c.context.unclassifiedTokens+c.context.assistantTokens,c.context.totalTokens);
  }
  const recovered=conversation({...snapshot,requests:{t:[before,after]},projection:{...projection,turnItems:[reset]}});
  assert.equal(recovered.context.toolResultsTokens,91000);
});

test('a new turn can show the previous exact window but cannot reuse its mix for a different input',()=>{
  const projection={thread:{id:'A'},providerTurns:[
    {...provider,tokenUsage:hostWindow(before),providerThreadId:'local'}, {...liveTurn,id:'new'}]};
  const s={threadId:'A',requests:{t:[before]},projection};
  assert.equal(conversation(s).context.toolResultsTokens,90000);
  assert.equal(conversation({...s,requests:{t:[before],new:[after]}}).context.toolResultsTokens,90000);
  assert.equal(conversation({...s,context:hostWindow(after)}).context.toolResultsTokens,undefined);
});

test('missing telemetry, tool waits and short windows never manufacture first token samples',()=>{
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

test('only a matching Codex token_count supplies a missing limit, including after compaction',()=>{
  const {send,record,rows}=reader();
  const count=(n,u)=>send(9300,{turn_id:undefined,type:'token_count',info:{model_context_window:n,last_token_usage:u}});
  count(200000,{...usage,output_tokens:1});
  count(-1,usage);
  assert.equal(rows()[0].limitTokens,undefined);
  count(200000,usage);
  assert.equal(rows().length,1);
  assert.equal(view(rows()).context.limitTokens,200000);
  assert.equal(view(rows(),provider,{maxTokens:300000}).context.limitTokens,300000);
  send(9400,{message:'summary'},'compacted');
  assert.equal(view(rows()).context.totalTokens,null);
  assert.equal(view(rows()).totalTokens,100916);
  record(9500,'after',usage);
  const recovered=view(rows(),{...provider,turnTokenUsage:null});
  assert.ok(recovered.context.checkpointTokens>0);
  assert.equal(recovered.context.limitTokens,undefined);
});

test('compaction before a new turn has usage invalidates the legacy tail until rollback',()=>{
  const {send,rows}=reader();
  const legacy=()=>conversation({threadId:'A',projection:{thread:{id:'A'},providerTurns:[]},requests:{$history:rows()}});
  send(9500,{type:'task_started',turn_id:'new'});
  send(9600,{turn_id:undefined,message:'summary'},'compacted');
  assert.equal(legacy().context.totalTokens,null);
  assert.equal(legacy().totalTokens,100916);
  send(9700,{type:'thread_rolled_back',num_turns:1});
  assert.equal(legacy().context.totalTokens,100916);
});

test('AGY routed response prices take precedence over a conflicting placeholder',()=>{
  const read=responseModel=>{
    const modelUsage={inputTokens:10000,cacheReadTokens:0,outputTokens:1000,model:'MODEL_PLACEHOLDER_M18'};
    const rows=agyRequests([{metadata:{modelUsage,responseModel,createdAt:new Date(start).toISOString(),
      completedAt:new Date(start+1000).toISOString()}}]);
    assert.equal(rows[0].modelKey,modelUsage.model);
    assert.equal(rows[0].responseModel,responseModel);
    return view(rows,{id:'t',status:'completed'});
  };
  const plain=read('gemini-4-helium');
  assert.equal(plain.sessionCostUsd,0.0225);
  for (const route of ['ldc/gemini-4-helium','router/google/gemini-4-helium']) {
    const routed=read(route);
    assert.equal(routed.recentSteps[0].modelUpstream,route);
    assert.equal(routed.sessionCostUsd,plain.sessionCostUsd);
  }
});

test('AGY partial categories require direct step metadata and matching provider counters',()=>{
  const usage={inputTokens:100,cacheReadTokens:900,outputTokens:50,model:'test'};
  const steps=[{metadata:{modelUsage:usage,createdAt:new Date(start).toISOString(),
    completedAt:new Date(start+1000).toISOString()}}];
  const read=(stepIndices=[0],u=usage)=>agyRequests(steps,[{stepIndices,chatModel:{
    usage:u,promptSections:[{title:'System prompt',numTokens:800}]}}])[0];
  const row=read();
  const host={usedTokens:1050,maxTokens:5000};
  const ctx=(r,h=host)=>contextWindow(h,[r]);
  assert.equal(row.contextMatched,true);
  assert.equal(ctx(row).systemPromptTokens,800);
  assert.equal(ctx(row).unclassifiedTokens,200);
  assert.equal(ctx(row).assistantTokens,50);
  assert.equal(ctx(row).source,'localEstimate');
  assert.equal(ctx(row).limitTokens,5000);
  assert.equal(ctx(row,{usedTokens:1000}).unclassifiedTokens,200);
  assert.equal(ctx(row,{usedTokens:1000}).assistantTokens,0);
  // Overestimates up to 2x input scale down proportionally without folding output into input.
  for (const [bd,expectedSys,expectedUnclassified] of [
    [{systemPromptTokens:1100,totalTokens:1100},1000,undefined],
    [{systemPromptTokens:2000,totalTokens:2000},1000,undefined],
    [{systemPromptTokens:1050,totalTokens:1050},1000,undefined],
    [{systemPromptTokens:900,totalTokens:1200},750,250],
    [{systemPromptTokens:600,totalTokens:800},600,400],
  ]) {
    const out=ctx({...row,contextBreakdown:bd});
    assert.equal(out.systemPromptTokens,expectedSys);
    assert.equal(out.unclassifiedTokens,expectedUnclassified);
    assert.equal(out.assistantTokens,50);
    assert.equal(out.totalTokens,1050);
    assert.equal(out.source,'localEstimate');
  }
  // Real-scale AGY overestimate preserves historical assistant, conserves total, and adds current output.
  const scaled=contextWindow({usedTokens:283425,maxTokens:1048576},[{
    ...row,inputTokens:2478,cacheReadTokens:280394,outputTokens:553,
    contextBreakdown:{systemPromptTokens:17300,userRulesTokens:0,assistantTokens:80000,toolResultsTokens:200000,totalTokens:297300},
  }]);
  assert.equal(scaled.userRulesTokens,0);
  assert.equal(scaled.totalTokens,283425);
  assert.equal(scaled.limitTokens,1048576);
  assert.equal(scaled.unclassifiedTokens,undefined);
  assert.equal(scaled.source,'localEstimate');
  assert.ok(scaled.assistantTokens>553);
  assert.equal(scaled.systemPromptTokens+scaled.userRulesTokens+scaled.assistantTokens+scaled.toolResultsTokens,283425);
  // Largest-remainder tie handling keeps zero buckets empty and sums exactly to input.
  const rem=ctx({...row,contextBreakdown:{systemPromptTokens:400,userInputTokens:400,toolResultsTokens:400,mcpToolsTokens:0,totalTokens:1200}});
  assert.equal(rem.mcpToolsTokens,0);
  assert.equal(rem.unclassifiedTokens,undefined);
  assert.deepEqual([rem.systemPromptTokens,rem.userInputTokens,rem.toolResultsTokens],[334,333,333]);
  assert.equal(rem.assistantTokens,50);
  // Zero reported input must never scale or divide by zero.
  assert.equal(contextWindow({usedTokens:50,maxTokens:5000},[{...row,inputTokens:0,cacheReadTokens:0,outputTokens:50,
    contextBreakdown:{systemPromptTokens:10,totalTokens:10}}]).unclassifiedTokens,50);
  for (const r of [read([]),read([1]),read([0],{...usage,outputTokens:30}),
      {...row,isCompactionStep:true},{...row,isComplete:false},
      {...row,contextBreakdown:{systemPromptTokens:2001,totalTokens:2001}},
      {...row,contextBreakdown:{systemPromptTokens:900,totalTokens:800}}]) {
    assert.equal(ctx(r).unclassifiedTokens,1050);
    assert.equal(ctx(r).systemPromptTokens,undefined);
  }
  assert.equal(ctx(row,{usedTokens:1049}).systemPromptTokens,undefined);
  assert.equal(ctx(row,{...host,cachedInputTokens:700}).systemPromptTokens,undefined);
  const projection={thread:{id:'A',activeProviderThreadId:'p'},
    providerThreads:[{id:'other',contextUsage:{usedTokens:9}},{id:'p',contextUsage:host}],
    providerTurns:[{id:'t',providerThreadId:'p',status:'completed'}]};
  const selected=()=>conversation({threadId:'A',projection,requests:{t:[row]}});
  assert.equal(selected().contextUsedPct,21);
  assert.equal(selected().context.unclassifiedTokens,200);
  assert.equal(selected().context.assistantTokens,50);
  assert.equal(selected().totalTokens,1050);
  projection.providerTurns.unshift({id:'prev',providerThreadId:'p',status:'completed',
    tokenUsage:{usedTokens:35,maxTokens:1000}});
  assert.equal(selected().context.totalTokens,1050);
  assert.equal(selected().context.systemPromptTokens,800);
  projection.providerThreads[1].contextUsage={...host,cachedInputTokens:800};
  assert.equal(selected().context.totalTokens,35);
  projection.providerThreads[1].contextUsage=host;
  projection.providerTurns.shift();
  projection.turnItems=[{type:'context_compaction',status:'completed',completedAt:start+1200}];
  assert.equal(selected().context.systemPromptTokens,undefined);
  projection.providerTurns[0].promptDropped=true;
  assert.equal(selected().context.totalTokens,null);
});

test('a file change before usage is not the request start',t=>{
  const db=measurements(':memory:');
  t.after(()=>db.close());
  const {rows,record,send}=reader();
  send(19800,{type:'item_completed',item:{type:'FileChange'},completed_at_ms:start+19800});
  record(20000,'second',usage);
  db.record(session,{start:start+10000,end:start+20000,ttft:3500,input:100662,cache:98200,output:254});
  assert.equal(rows(db.match)[1].nativeTtftSec,3.5);
  db.record(session,{start:start+10050,end:start+20001,ttft:3550,input:100662,cache:98200,output:254});
  assert.equal(rows(db.match)[1].nativeTtftSec,null);
});

test('changing launch arguments is reversible and blocked during an active run',t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'t3-config-'));
  const file=path.join(dir,'settings.json');
  const db=new DatabaseSync(path.join(dir,'statev2.sqlite'));
  t.after(()=>{db.close();fs.rmSync(dir,{recursive:true,force:true});});
  const config={providerInstances:{codex:{driver:'codex',config:{launchArgs:'-c existing="two  spaces"'}}},other:12};
  fs.writeFileSync(file,JSON.stringify(config));
  db.exec("CREATE TABLE orchestration_v2_projection_runs(provider_instance_id,status); INSERT INTO orchestration_v2_projection_runs VALUES ('codex','running')");
  const run=mode=>spawnSync(process.execPath,['scripts/telemetry.mjs',mode],{encoding:'utf8',
    env:{...process.env,T3CODE_CODEX_LAUNCH_ARGS:'',T3_USERDATA_DIR:dir,T3_MONITOR_DATA_DIR:dir,T3_MONITOR_PORT:'43219'}});
  assert.match(run('enable').stderr,/Codex is busy/);
  assert.deepEqual(JSON.parse(fs.readFileSync(file)),config);
  db.exec("UPDATE orchestration_v2_projection_runs SET status='completed'");
  assert.equal(run('enable').status,0);
  const enabled=JSON.parse(fs.readFileSync(file)).providerInstances.codex.config.launchArgs;
  assert.match(enabled,/otel\.log_user_prompt=false/);
  assert.ok(enabled.includes('127.0.0.1:43219/'));
  assert.match(run('status').stdout,/^Configured/);
  assert.match(run('enable').stdout,/Unchanged/);
  assert.equal(run('disable').status,0);
  assert.deepEqual(JSON.parse(fs.readFileSync(file)),config);
});
