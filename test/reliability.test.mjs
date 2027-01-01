import test from 'node:test';
import assert from 'node:assert/strict';
import { codexReader } from '../backend/requests.mjs';
import { claudeReader, claudeRows, cachedClaudeRows, matchesHostUsage } from '../backend/history.mjs';
import { measurements } from '../backend/measurements.mjs';
import { reconciles } from '../shared/reconcile.mjs';
import { nativeHistory } from '../src/native.js';
import { usageRequest, aggregate, combineUsage, conversation } from '../src/telemetry.js';
import { resolveOverviewMetricCell } from '../src/registries/metricRegistry.js';
import { buildStepsMarkdownReport,buildConsumptionXlsx } from '../src/core/reportExporter.js';
import { MEASUREMENT_VERSION } from '../trajectory-metrics.mjs';

const start=Date.parse('2026-12-01T00:00:00Z');
const send=(r,ms,p,type='event_msg')=>r.read(JSON.stringify({type,timestamp:new Date(start+ms).toISOString(),
  payload:{turn_id:'t',...p}}));
const record=(r,ms,id)=>send(r,ms,{model:'gpt-6.3-astra',response_id:id,
  usage:{input_tokens:500,cached_input_tokens:40,output_tokens:400,reasoning_output_tokens:300}},'token_usage_record');

test('history keeps the observed decode numerator and never overrides an ambiguous stream',t=>{
  const db=measurements(':memory:');
  t.after(()=>db.close());
  const r=codexReader();
  send(r,0,{type:'task_started'});
  record(r,5000,'r');
  const timed={start,end:start+5000,ttft:3000,flow:1750,input:500,cache:40,output:400};
  db.record('s',timed);
  const prior=r.requests('t','s',db.match);
  assert.equal(prior[0].totalTokPerSec,50);
  assert.equal(r.requests('t','s',undefined,prior)[0].totalTokPerSec,50);
  db.record('s',{...timed,end:timed.end+1});
  const [row]=r.requests('t','s',db.match,prior);
  assert.equal(row.totalTokPerSec,null);
  assert.equal(row.nativeTtftSec,null);
});

test('one OTLP event cannot time two adjacent requests',t=>{
  const db=measurements(':memory:');
  t.after(()=>db.close());
  const r=codexReader();
  send(r,0,{type:'task_started'});
  record(r,1500,'a');record(r,2600,'b');
  db.record('s',{start:start+700,end:start+2000,ttft:400,input:500,cache:40,output:400});
  assert.deepEqual(r.requests('t','s',db.match).map(x=>x.nativeTtftSec),[null,null]);
});

test('observed answer onset excludes hidden reasoning without inventing TTFT',()=>{
  const r=codexReader();
  send(r,0,{type:'task_started'});
  send(r,3500,{type:'item_completed',item:{type:'AgentMessage'},started_at_ms:start+3000,completed_at_ms:start+3500});
  record(r,5000,'a');
  const [row]=r.requests('t');
  assert.equal(row.totalTokPerSec,50);
  assert.equal(row.nativeTtftSec,null);
  send(r,5001,{type:'task_complete',time_to_first_token_ms:3000,duration_ms:5000});
  assert.equal(r.requests('t')[0].nativeTtftSec,3);
  assert.equal(r.requests('t')[0].totalTokPerSec,50);
});

test('a later turn TTFT does not move the observed reasoning start',()=>{
  const r=codexReader();
  send(r,0,{type:'task_started'});
  send(r,1500,{type:'item_completed',item:{type:'Reasoning'},started_at_ms:start+1000,completed_at_ms:start+1500});
  record(r,5000,'a');
  assert.equal(r.requests('t')[0].totalTokPerSec,100);
  send(r,5001,{type:'task_complete',time_to_first_token_ms:3000,duration_ms:5000});
  const [row]=r.requests('t');
  assert.equal(row.nativeTtftSec,3);
  assert.equal(row.decodeStartSec,1);
  assert.equal(row.totalTokPerSec,100);
});

test('duplicate native turns, unknown historical model and incomplete cache totals',()=>{
  const u={usageStatus:'complete',inputTokens:500,outputTokens:60};
  const turn={id:'one',nativeTurnRef:{nativeId:'a'},providerThreadId:'s',turnTokenUsage:u};
  const another={...turn,id:'two',nativeTurnRef:{nativeId:'b'},turnTokenUsage:{...u,cachedInputTokens:400}};
  const providerTurns=[turn,{...turn,id:'retry'},another];
  const c=conversation({thread:{id:'a',modelSelection:{model:'gpt-6.3-astra'}},
    projection:{thread:{id:'a'},providerTurns}});
  assert.equal(c.stepCount,2);
  assert.equal(c.totalTokens,1120);
  assert.equal(c.recentSteps.find(s=>s.turnId==='two').costUsd,null);
  assert.equal(c.sessionCacheHitPct,null);
  const md=buildStepsMarkdownReport(c.recentSteps,{locale:'en-US'});
  assert.doesNotMatch(md,/40\.0%|—%/);
  assert.match(md,/Cache 400 · 80\.0% \(partial\)/);
  assert.equal(c.partialCacheHitPct,80);
  assert.equal(c.partialCostUsd,null);
  assert.equal(resolveOverviewMetricCell('session_cost',{active:c}).valueText,'—');
  const multi=conversation({threadId:'m',thread:{id:'m',modelSelection:{model:'gpt-6.3-astra'}},
    projection:{thread:{id:'m'},providerTurns:[{id:'m1',turnTokenUsage:{...u,cachedInputTokens:100,
      models:['gpt-6.3-astra','claude-sonnet']}}]}});
  assert.equal(multi.recentSteps[0].costUsd,null);
  const row={source:'codex',inputTokens:200,cacheReadTokens:50,outputTokens:30,isComplete:true,createdAtMs:start};
  const detail=conversation({threadId:'m',projection:{thread:{id:'m'},providerTurns:[
    {id:'m1',model:'gpt-6.3-astra',turnTokenUsage:{...u,cachedInputTokens:100,models:['gpt-6.3-astra','claude-sonnet']}}]},
    requests:{m1:[row,{...row,createdAtMs:start+1,modelKey:'gpt-6.3-astra'}]}});
  assert.equal(detail.stepCount,2);
  assert.ok(detail.recentSteps.every(s=>s.granularity==='request'));
  assert.ok(detail.recentSteps[0].costUsd>0);
  assert.equal(detail.recentSteps[1].costUsd,null);
  assert.equal(detail.sessionCostUsd,null);
});

test('rollback removes counters and model steps but preserves earlier tool history',()=>{
  const r=codexReader();
  send(r,0,{type:'task_started',turn_id:'old'});
  send(r,1,{type:'message',role:'user',content:'kept'},'response_item');
  send(r,2,{type:'task_started'});
  send(r,3,{type:'function_call_output',output:'a'.repeat(500)},'response_item');
  record(r,4,'removed');
  send(r,5,{type:'thread_rolled_back',num_turns:1});
  assert.deepEqual(r.turnIds(),['old']);
  send(r,6,{type:'task_started'});
  record(r,1000,'new');
  const c=r.requests('t')[0].contextBreakdown;
  assert.ok(c.userInputTokens>0);
  assert.equal(c.toolResultsTokens,undefined);
  assert.equal(Object.values(c).reduce((a,b)=>a+b),500);
});

test('Claude repeats blocks, isolates sessions and counts cache creation once',()=>{
  const reader=claudeReader('s');
  for(const [id,sessionId,output_tokens] of [['a','s',10],['a','s',20],['b','elsewhere',90]]) {
    reader.read(JSON.stringify({type:'assistant',sessionId,timestamp:new Date(start).toISOString(),
      message:{id,model:'test',content:'never copy',usage:{input_tokens:100,cache_read_input_tokens:80,
        cache_creation_input_tokens:5,output_tokens}}}));
  }
  const rows=reader.requests({imported:true});
  assert.equal(rows.length,1);
  assert.ok(!JSON.stringify(rows).includes('never copy'));
  const u={usageStatus:'complete',inputTokens:185,cachedInputTokens:80,cacheCreationTokens:5,
    outputTokens:20,reasoningTokens:0};
  assert.ok(reconciles(rows,u));
  for (const k of ['cachedInputTokens','cacheCreationTokens','reasoningTokens'])
    assert.equal(reconciles(rows,{...u,[k]:u[k]+1}),false);
  assert.equal(reader.requests({start:new Date(start+1).toISOString()}).length,0);
});

test('an interrupted Claude turn stops before the next turn starts',()=>{
  const reader=claudeReader('s');
  for(const [id,ms] of [['a',1000],['b',3000],['c',5000]]) reader.read(JSON.stringify({type:'assistant',sessionId:'s',
    timestamp:new Date(start+ms).toISOString(),message:{id,model:'test',usage:{input_tokens:100,output_tokens:85}}}));
  const at=ms=>new Date(start+ms).toISOString();
  const archive=reader.requests({imported:true});
  for (const read of [reader.requests,r=>claudeRows(archive,r)]) {
    assert.equal(read({start:at(0),historyUntil:at(3000)}).length,1);
    assert.equal(read({start:at(0),finish:at(3000),historyUntil:at(3000)}).length,1);
    assert.equal(read({start:at(3000),finish:at(5000)}).length,2);
    assert.equal(read({start:at(0),finish:at(1000),historyUntil:at(5000)}).length,1);
  }
});

test('archived Claude usage requires a matching identity and safe deduplication keys',()=>{
  const cache={models:['test'],sessions:['a']};
  const tuple=[start,0,0,20,30,4,5,2,'private-key',null,0,null];
  const entry={p:'claude',mr:0,r:[tuple,tuple],t:[]};
  const rows=cachedClaudeRows(entry,cache,'a');
  assert.equal(rows.length,1);
  assert.equal(rows[0].inputTokens,24);
  assert.ok(!JSON.stringify(rows).includes('private-key'));
  assert.equal(cachedClaudeRows(entry,cache,'b'),undefined);
  assert.equal(cachedClaudeRows({...entry,r:[[0,1,2]]},cache,'a'),undefined);
});

test('a divergent ledger can only be replaced by exact per-response host accounting',()=>{
  const r=codexReader();
  send(r,0,{type:'task_started'});record(r,5000,'a');
  const rows=r.requests('t');
  const ok=[start+5000,460,40,0,400,300];
  assert.ok(matchesHostUsage(rows,[ok]));
  assert.equal(matchesHostUsage(rows,[ok,ok]),false);
  assert.equal(matchesHostUsage(rows,[[start+5000,470,30,0,400,300]]),false);
  assert.equal(matchesHostUsage(rows,[[start+12000,...ok.slice(1)]]),false);
});

test('host reconciliation keeps the original usage timestamp when late OTLP revises timing',()=>{
  const r=codexReader();send(r,0,{type:'task_started'});record(r,5000,'a');
  const timed={start:start+500,end:start+4500,ttft:1000,input:500,cache:40,output:400};
  const db=measurements(':memory:');db.record('s',timed);
  const [row]=r.requests('t','s',db.match);
  assert.equal(row.createdAtMs,start+500);
  assert.equal(row.usageCreatedAtMs,start);
  assert.equal(row.usageEndAtMs,start+5000);
  assert.equal(matchesHostUsage([row],[[start+5000,460,40,0,400,300]]),true);
  db.close();
});

test('first load publishes directory and unaffected details despite a missing snapshot',async t=>{
  const {fetch,document}=globalThis;
  let missing=true,n=0;
  globalThis.document={hidden:false,addEventListener(){}};
  globalThis.fetch=async url=>{
    if(String(url).includes('index.json'))
      return new Response(JSON.stringify({a:{native:true,revision:'1'},b:{native:true,revision:'2'}}));
    return missing && String(url).includes('revision=1')?new Response('',{status:404}):new Response('{"t":[]}');
  };
  const history=nativeHistory('e',()=>['a','b'],()=>n++);
  t.after(()=>{history.dispose();Object.assign(globalThis,{fetch,document});});
  await history.sync();
  assert.ok(n>0);assert.ok(history.records('b'));assert.equal(history.records('a'),undefined);
  missing=false;await history.sync();assert.ok(history.records('a'));
});

test('custom windows cover precise half-open bounds including partial days and DST',()=>{
  const tz=process.env.TZ;
  try {
    process.env.TZ='America/New_York';
    const end=+new Date(2026,10,3,0,0);
    for (const hours of [24,24.01,25,47,48,49,72,99,130]) {
      const from=end-hours*3600000;
      const req=usageRequest({selectedTimeRange:'custom',customStartMs:from,customEndMs:end});
      let cursor=from;
      assert.ok(req.inputs.length<=5);
      for (const i of req.inputs) {
        if (i.resolution==='hour') {
          assert.equal(Date.parse(i.sinceTime),cursor);
          assert.ok(Date.parse(i.untilTime)-cursor<=86400000);
          cursor=Date.parse(i.untilTime);
        } else {
          assert.equal(+new Date(i.sinceDay+'T00:00:00'),cursor);
          const until=new Date(i.untilDay+'T00:00:00');
          until.setDate(until.getDate()+1);
          cursor=+until;
        }
      }
      assert.equal(cursor,end);
      const {consumption:c}=aggregate({buckets:[]},req);
      assert.equal(c.trendStartMs,from);assert.equal(c.trendEndMs,end);
    }
  } finally { if (tz==null) delete process.env.TZ; else process.env.TZ=tz; }
  const ok={data:{buckets:[{}]}};
  assert.equal(combineUsage([ok,{error:true}]).data,undefined);
  assert.equal(combineUsage([ok,{isPending:true}]).data,undefined);
  assert.equal(combineUsage([ok,ok]).data.buckets.length,2);
});

test('summary and export keep AGY median, exclude ineligible steps, and preserve unknown costs',()=>{
  const row=(out,sec,extra={})=>({source:'codex',modelKey:'gpt-6.3-astra',createdAtMs:start,
    inputTokens:100,cacheReadTokens:0,outputTokens:out,isComplete:true,speedSampleEligible:true,
    measurementVersion:MEASUREMENT_VERSION,totalDurationSec:sec+1,nativeTtftSec:1,totalTokPerSec:out/sec,...extra});
  const rows=[row(200,5),row(600,3),row(900,1,{speedSampleEligible:false,modelKey:'unknown'})];
  const active=conversation({threadId:'a',projection:{thread:{id:'a'},providerTurns:[]},requests:{$history:rows}});
  assert.equal(active.stepCount,3);
  assert.equal(active.avgTokPerSec,120);
  assert.equal(active.sessionCostUsd,null);
  assert.equal(active.partialCostUsd,active.costUsd);
  assert.equal(active.sessionCacheHitPct,0);
  assert.equal(active.partialCacheHitPct,null);
  assert.match(resolveOverviewMetricCell('session_cost',{active}).valueText,/^\$/);
  assert.match(resolveOverviewMetricCell('avg_tps',{active}).valueText,/120/);
  assert.match(buildStepsMarkdownReport(active.recentSteps,{locale:'en-US'}),/Avg Speed\*\*: 120 tok\/s/);
  const req=usageRequest({selectedTimeRange:'24h'},start);
  const {consumption,modelBreakdown}=aggregate({buckets:[{model:'missing',provider:'other',
    hourStart:req.input.sinceTime,records:1,unpricedRecords:1,totals:{outputTokens:8}}]},req);
  const xml=Buffer.from(buildConsumptionXlsx(consumption,modelBreakdown)).toString('utf8');
  assert.match(xml,/sheet4.xml/);
  for (const sheet of xml.split('PK\x03\x04').filter(s=>/sheet[34]\.xml/.test(s) && s.includes('<worksheet'))) {
    assert.doesNotMatch(sheet,/<c r="H[23]"[^>]*><v>0<\/v>/);
  }
});
