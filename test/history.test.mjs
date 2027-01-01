import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { zstdCompressSync } from 'node:zlib';
import { hash, measurements } from '../backend/measurements.mjs';
import { childSnapshotReady, conversation } from '../src/telemetry.js';
import { retryMatcher } from '../src/native.js';

test('different live sessions override weak retry matches and stale ledger aliases in either order',async()=>{
  const matchKeys=[hash(JSON.stringify(['a','provider','pt','shared']))];
  const first={id:'first',startedAt:100,status:'completed',providerThreadId:'pt',runId:'r1',
    model:'gpt-6.3-astra',turnTokenUsage:{usageStatus:'complete',inputTokens:100,cachedInputTokens:0,outputTokens:50}};
  const next={...first,id:'next',startedAt:200,runId:'r2',turnTokenUsage:{...first.turnTokenUsage,outputTokens:150}};
  const live=(t,session)=>({...t,nativeThreadRef:{nativeId:session},nativeTurnRef:{nativeId:'shared'}});
  const a=live(first,'s1'),b=live(next,'s2');
  for (const ledger of [[{...first,matchKeys}],
    [{...first,matchKeys},{...next,ledgerId:'first',matchKeys}],
    [{...next,matchKeys},{...first,ledgerId:'next',matchKeys}]]) {
    const requests={$turns:ledger};
    const {promise,resolve}=Promise.withResolvers();
    const match=retryMatcher(resolve);
    const host={thread:{id:'a'},providerTurns:[b]};
    if (match(host,ledger).retryPending) await promise;
    const read=projection=>conversation({thread:{id:'a',stepCount:1},requests,projection});
    for (const providerTurns of [[a,b],[b,a]]) {
      const linked=match({...host,providerTurns},ledger);
      const result=read(linked);
      assert.equal(result.incomplete,false);
      assert.equal(result.totalTokens,400);
      assert.equal(result.stepCount,2);
      assert.equal(childSnapshotReady(linked,ledger),false);
      const paged=read(match({...host,providerTurns:[b]},ledger));
      assert.equal(paged.totalTokens,400);
      assert.equal(paged.stepCount,2);
      for (const [id,tokens] of [['r1',250],['r2',150]]) {
        const rolled=read({...linked,runs:[{id,status:'rolled_back'}]});
        assert.equal(rolled.totalTokens,tokens);
        assert.equal(rolled.stepCount,1);
        assert.equal(rolled.incomplete,false);
      }
    }
    const same=read(match({...host,providerTurns:[live(first,'s2'),b]},ledger));
    assert.equal(same.totalTokens,250);
    assert.equal(same.stepCount,1);
  }
});

test('legacy migration, compressed lookup, continuation and late timing after restart',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'t3-monitor-history-'));
  const prev=[process.env.T3_USERDATA_DIR,process.env.CODEX_HOME];
  const claude=process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR=dir;
  process.env.T3_USERDATA_DIR=process.env.CODEX_HOME=dir;
  const db=new DatabaseSync(path.join(dir,'statev2.sqlite'));
  const provider=new DatabaseSync(path.join(dir,'state_5.sqlite'));
  const ledger=path.join(dir,'private.sqlite');
  let store=measurements(ledger);
  t.after(()=>{
    if (claude==null) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR=claude;
    for (const [i,k] of ['T3_USERDATA_DIR','CODEX_HOME'].entries()) {
      if (prev[i]==null) delete process.env[k]; else process.env[k]=prev[i];
    }
    store.close();db.close();provider.close();
    fs.rmSync(dir,{recursive:true,force:true,maxRetries:3});
  });
  const {collector}=await import('../backend/local.mjs');
  fs.writeFileSync(path.join(dir,'environment-id'),'local');
  fs.mkdirSync(path.join(dir,'sessions'));
  const file=path.join(dir,'sessions','rollout-abc.jsonl');
  const start=Date.parse('2026-12-01T00:00:00Z');
  const line=(ms,type,payload)=>JSON.stringify({type,timestamp:new Date(start+ms).toISOString(),payload});
  const data=['old','new'].flatMap((turn_id,i)=>[
    line(10000*i,'event_msg',{type:'task_started',turn_id,model_context_window:1000}),
    line(10000*i+100,'turn_context',{turn_id,model:'auto/gpt-6.3-astra',effort:i?'high':'low'}),
    line(10000*i+200,'response_item',{type:'message',role:'user',content:'never save me'}),
    line(10000*i+4000,'token_usage_record',{turn_id,response_id:turn_id,model:'gpt-6.3-astra',
      usage:{input_tokens:100,cached_input_tokens:15,output_tokens:70}})]);
  fs.writeFileSync(file+'.zst',zstdCompressSync(Buffer.from(data.join('\n')+'\n')));
  provider.exec('CREATE TABLE threads(id,rollout_path,tokens_used)');
  provider.prepare("INSERT INTO threads VALUES('abc',?,340)").run(file);
  db.exec(`CREATE TABLE orchestration_v2_projection_provider_turns(thread_id,provider_turn_id,status,started_at,completed_at,payload_json,provider_thread_id,run_attempt_id);
    CREATE TABLE orchestration_v2_projection_threads(thread_id,deleted_at,archived_at,default_provider,payload_json);
    CREATE TABLE orchestration_v2_projection_provider_threads(provider_thread_id,driver,payload_json);
    CREATE TABLE orchestration_v2_projection_run_attempts(attempt_id,run_id);
    CREATE TABLE orchestration_v2_projection_runs(run_id,status);
    CREATE TABLE provider_session_runtime(thread_id,resume_cursor_json);
    INSERT INTO orchestration_v2_projection_threads VALUES('a',NULL,NULL,'codex','{"historyOrigin":"v1_import"}');
    INSERT INTO provider_session_runtime VALUES('a','{"threadId":"abc"}')`);
  const out=path.join(dir,'out');
  const read=name=>JSON.parse(fs.readFileSync(path.join(out,hash('local'),name+'.json')));
  let update=collector(out,store);
  update();
  assert.equal(read('index').a.stepCount,2);
  assert.ok(!JSON.stringify(read(hash('a'))).includes('never save me'));
  db.exec(`INSERT INTO orchestration_v2_projection_provider_threads VALUES ('pt','codex','{"nativeThreadRef":{"nativeId":"abc"}}');
    UPDATE orchestration_v2_projection_threads SET payload_json=json_set(payload_json,'$.activeProviderThreadId','pt')`);
  const imported=(activeProviderThreadId='pt')=>conversation({threadId:'a',requests:read(hash('a')),
    projection:{thread:{id:'a',activeProviderThreadId},providerTurns:[]}});
  update();
  assert.equal(imported().contextUsedPct,17);
  assert.equal(imported().context.assistantTokens,70);
  assert.ok(imported().context.userInputTokens>0);
  assert.equal(imported().totalTokens,340);
  assert.equal(imported('other').context.totalTokens,null);
  assert.ok(!JSON.stringify(read(hash('a'))).includes('abc'));
  db.exec("UPDATE orchestration_v2_projection_provider_threads SET payload_json='{}'");
  update();
  assert.equal(imported().context.totalTokens,null);
  db.exec(`UPDATE orchestration_v2_projection_provider_threads SET payload_json='{"nativeThreadRef":{"nativeId":"abc"}}'`);
  provider.exec('UPDATE threads SET tokens_used=999');
  update();
  assert.equal(read('index').a.native,false);
  assert.equal(read('index').a.legacyTurns,2);
  update=collector(out,store);
  assert.equal(update().failed,0);
  assert.equal(read('index').a.legacyTurns,2);
  provider.exec('UPDATE threads SET tokens_used=340');
  db.exec(`INSERT INTO orchestration_v2_projection_provider_turns VALUES ('a','v2','completed','2026-12-01T00:00:05Z','2026-12-01T00:00:14Z',
    '{"nativeTurnRef":{"nativeId":"new"},"turnTokenUsage":{"usageStatus":"complete","inputTokens":100,"outputTokens":70,"cachedInputTokens":15}}','pt','run')`);
  assert.equal(update().failed,0);
  assert.equal(read('index').a.stepCount,2);
  assert.equal(read(hash('a')).$history.length,1);
  assert.equal(read('index').a.ledger,true);
  assert.equal(read('index').a.child,undefined);
  assert.deepEqual(read(hash('a')).$turns.map(t=>t.id),['v2']);
  assert.equal(imported().totalTokens,340);
  assert.equal(read(hash('a')).$history[0].historyProviderId,undefined);
  assert.equal(read(hash('a')).v2[0].nativeTtftSec,null);
  store.record('abc',{start,end:start+5400,ttft:1000,input:100,cache:15,output:70});
  store.record('abc',{start:start+10000,end:start+14000,ttft:1300,input:100,cache:15,output:70});
  store.close();
  store=measurements(ledger);
  update=collector(out,store);update();
  const requests=read(hash('a'));
  assert.equal(requests.$history[0].nativeTtftSec,1);
  assert.equal(requests.$history[0].effort,'low');
  assert.equal(requests.v2[0].effort,'high');
  assert.equal(requests.v2[0].nativeTtftSec,1.3);
  assert.equal(conversation({threadId:'a',projection:{thread:{id:'a'},providerTurns:[{id:'v2'}]},requests}).totalTokens,340);
  // The raw first v2 turn remains a boundary even if T3 rolls it back.
  db.exec(`INSERT INTO orchestration_v2_projection_run_attempts VALUES ('run','r');
    INSERT INTO orchestration_v2_projection_runs VALUES ('r','rolled_back');`);
  assert.equal(update().failed,0);
  assert.equal(read('index').a.stepCount,1);
  assert.equal(read(hash('a')).$history.length,1);
  assert.equal(read(hash('a')).v2,undefined);
  const projection={thread:{id:'a'},providerTurns:[{id:'v2',runAttemptId:'run'}],
    attempts:[{id:'run',runId:'r'}],runs:[{id:'r',status:'rolled_back'}]};
  const total=()=>conversation({threadId:'a',projection,requests:read(hash('a'))}).totalTokens;
  assert.equal(total(),170);
  db.exec(`INSERT INTO orchestration_v2_projection_provider_turns VALUES ('a','v3','completed','2026-12-01T00:00:20Z','2026-12-01T00:00:24Z',
    '{"nativeTurnRef":{"nativeId":"final"},"turnTokenUsage":{"usageStatus":"complete","inputTokens":100,"outputTokens":70,"cachedInputTokens":15}}','pt','next');
    INSERT INTO orchestration_v2_projection_provider_turns SELECT thread_id,'duplicate',status,'2026-12-01T00:00:21Z',completed_at,payload_json,provider_thread_id,run_attempt_id
    FROM orchestration_v2_projection_provider_turns WHERE provider_turn_id='v3'`);
  const extra=[line(20000,'event_msg',{turn_id:'final',type:'task_started'}),
    line(24000,'token_usage_record',{turn_id:'final',response_id:'final',model:'test',
      usage:{input_tokens:100,cached_input_tokens:15,output_tokens:70}})];
  fs.writeFileSync(file+'.zst',zstdCompressSync(Buffer.from([...data,...extra].join('\n')+'\n')));
  provider.exec('UPDATE threads SET tokens_used=510');
  assert.equal(update().failed,0);
  assert.equal(read('index').a.stepCount,2);
  assert.equal(read(hash('a')).$history.length,1);
  assert.equal(read(hash('a')).v2,undefined);
  projection.providerTurns.push({id:'v3'});
  assert.equal(total(),340);
  db.exec("UPDATE orchestration_v2_projection_provider_turns SET payload_json=json_remove(payload_json,'$.nativeTurnRef') WHERE provider_turn_id='v2'");
  provider.exec('UPDATE threads SET tokens_used=999');
  assert.equal(update().failed,0);
  assert.equal(read('index').a.stepCount,1);
  assert.deepEqual(Object.keys(read(hash('a'))),['v3','$turns']);
  const dedup=read(hash('a'));
  assert.deepEqual(dedup.$turns.map(t=>[t.id,t.ledgerId]),[['v3',undefined],['duplicate','v3']]);
  assert.equal(conversation({threadId:'a',projection:{thread:{id:'a'},providerTurns:[{id:'duplicate'}]},
    requests:dedup}).stepCount,1);
  assert.ok(!JSON.stringify(dedup.$turns).includes('final'));
  // The next retry is visible before the collector knows its T3 ID.
  const original=dedup.$turns[0];
  assert.ok(original.matchKeys.every(key=>/^[0-9a-f]{64}$/.test(key)));
  const retry={id:'new-attempt',providerThreadId:'pt',nativeTurnRef:{nativeId:'final'},
    status:'completed',startedAt:start+22000,turnTokenUsage:original.turnTokenUsage};
  for (const [visible,expected] of [[[retry],170],[[original,retry],170],
    [[{...retry,providerThreadId:'other',nativeThreadRef:{nativeId:'abc'}}],170],
    [[{...retry,nativeTurnRef:{nativeId:'different'}}],340],
    [[{...retry,nativeThreadRef:{nativeId:'different'}}],340],
    [[{...retry,providerThreadId:'other',nativeThreadRef:{nativeId:'different'}}],340]]) {
    const host={thread:{id:'a'},providerTurns:visible};
    const {promise,resolve}=Promise.withResolvers();
    const link=retryMatcher(resolve);
    const pending=link(host,dedup.$turns);
    assert.equal(childSnapshotReady(pending,dedup.$turns),false);
    const interim=conversation({threadId:'a',projection:pending,requests:dedup});
    assert.equal(interim.incomplete,true);
    assert.equal(interim.totalTokens,170);
    await promise;
    const resolved=conversation({threadId:'a',projection:link(host,dedup.$turns),requests:dedup});
    assert.equal(resolved.incomplete,false);
    assert.equal(resolved.totalTokens,expected);
    assert.equal(resolved.stepCount,expected/170);
  }
  assert.ok(Object.values(read(hash('a'))).every(Array.isArray));
  assert.equal(total(),170);
  db.exec(`INSERT INTO orchestration_v2_projection_run_attempts VALUES('next','first-run'),('retry','second-run');
    UPDATE orchestration_v2_projection_provider_turns SET run_attempt_id='retry',payload_json=json_set(payload_json,
    '$.turnTokenUsage.outputTokens',150) WHERE provider_turn_id='duplicate'`);
  assert.equal(update().failed,0);
  const revised=read(hash('a'));
  assert.equal(revised.$turns[0].id,'duplicate');
  assert.equal(conversation({threadId:'a',requests:revised}).totalTokens,250);
  assert.equal(conversation({threadId:'a',requests:revised,projection:{thread:{id:'a'},
    providerTurns:[original]}}).totalTokens,250);
  assert.equal(read('index').a.stepCount,1);
  const rolled={thread:{id:'a'},runs:[{id:'second-run',status:'rolled_back'}],providerTurns:[]};
  const afterRollback=conversation({thread:{id:'a',stepCount:1},requests:revised,projection:rolled});
  assert.equal(afterRollback.totalTokens,170);
  assert.equal(afterRollback.incomplete,false);
  assert.equal(afterRollback.recentSteps[0].turnId,'v3');
  assert.equal(childSnapshotReady(rolled,revised.$turns),false);
  // A local turn has only the provider key until the session ID is known.
  db.exec(`UPDATE orchestration_v2_projection_provider_threads SET payload_json='{}' WHERE provider_thread_id='pt'`);
  assert.equal(update().failed,0);
  const early=read(hash('a'));
  assert.equal(early.$turns[0].matchKeys.length,1);
  assert.equal(read('index').a.stepCount,1);
  const latest={...retry,nativeThreadRef:{nativeId:'abc'},
    turnTokenUsage:{...retry.turnTokenUsage,outputTokens:200}};
  const host={thread:{id:'a'},providerTurns:[latest]};
  const {promise,resolve}=Promise.withResolvers();
  const link=retryMatcher(resolve);
  assert.equal(link(host,early.$turns).retryPending,true);
  await promise;
  const recovered=conversation({threadId:'a',projection:link(host,early.$turns),requests:early});
  assert.equal(recovered.stepCount,1);
  assert.equal(recovered.totalTokens,300);
  assert.equal(recovered.incomplete,false);
  // Claude continuation keeps exactly the two earlier requests.
  fs.mkdirSync(path.join(dir,'projects','p'),{recursive:true});
  fs.writeFileSync(path.join(dir,'projects','p','cc.jsonl'),[1,2,3].map(n=>JSON.stringify({
    type:'assistant',sessionId:'cc',timestamp:new Date(start+n*10000).toISOString(),
    message:{id:'msg'+n,model:'test',usage:{input_tokens:100,output_tokens:85}}})).join('\n')+'\n');
  db.exec(`INSERT INTO orchestration_v2_projection_threads VALUES('b',NULL,NULL,'claudeAgent','{"historyOrigin":"v1_import"}');
    INSERT INTO provider_session_runtime VALUES('b','{"resume":"cc"}');
    INSERT INTO orchestration_v2_projection_provider_threads VALUES ('ptc','claudeAgent','{"nativeThreadRef":{"nativeId":"cc"}}');
    INSERT INTO orchestration_v2_projection_provider_turns VALUES ('b','v4','completed','2026-12-01T00:00:25Z','2026-12-01T00:00:35Z',
    '{"nativeTurnRef":{"nativeId":"third"},"turnTokenUsage":{"usageStatus":"complete","inputTokens":100,"outputTokens":85}}','ptc','next')`);
  update();
  assert.equal(read('index').b.stepCount,3);
  assert.equal(read(hash('b')).$history.length,2);
  assert.equal(conversation({threadId:'b',projection:{thread:{id:'b'},providerTurns:[{id:'v4'}]},
    requests:read(hash('b'))}).totalTokens,555);
  // An interrupted turn cannot absorb a later rolled-back request, even
  // when the transcript is subsequently rotated into the usage archive.
  db.exec(`INSERT INTO orchestration_v2_projection_provider_turns VALUES
    ('b','early','interrupted','2026-12-01T00:00:05Z',NULL,'{}','ptc','early'),
    ('b','discard','completed','2026-12-01T00:00:15Z','2026-12-01T00:00:24Z','{}','ptc','run')`);
  const verifyClaude=()=>{
    assert.equal(update().failed,0);
    const rows=read(hash('b'));
    assert.deepEqual(rows.$turns.map(t=>t.id),['early','v4']);
    assert.deepEqual([...rows.early,...rows.v4].map(s=>s.createdAtMs),[start+10000,start+30000]);
    assert.equal(read('index').b.stepCount,2);
  };
  verifyClaude();
  fs.unlinkSync(path.join(dir,'projects','p','cc.jsonl'));
  const entry={p:'claude',mr:0,r:[1,2,3].map(n=>[start+n*10000,0,0,100,0,0,85,0,'msg'+n,null,0]),t:[]};
  fs.writeFileSync(path.join(dir,'usage-scan-cache-v1.json'),JSON.stringify({
    models:['test'],sessions:['cc'],files:{'cc.jsonl':entry}}));
  verifyClaude();
  db.exec(`ALTER TABLE orchestration_v2_projection_runs ADD COLUMN payload_json;
    INSERT INTO orchestration_v2_projection_runs VALUES ('review','completed',
      '{"ordinal":2,"delegatedTaskId":"again","modelSelection":{"model":"auto/gpt-6.3-astra","options":[{"id":"private","value":"hidden"},{"id":"reasoningEffort","value":"high"}]}}');
    INSERT INTO orchestration_v2_projection_run_attempts VALUES ('try-review','review');
    INSERT INTO orchestration_v2_projection_threads VALUES('child',NULL,NULL,'other',
    '{"activeProviderThreadId":"pt-new","lineage":{"relationshipToParent":"subagent","parentThreadId":"a"}}');
    INSERT INTO orchestration_v2_projection_provider_threads VALUES ('ptx','other','{}');
    INSERT INTO orchestration_v2_projection_provider_turns VALUES ('child','v5','completed','2026-12-01T00:00:25Z','2026-12-01T00:00:35Z',
      '{"model":"gpt-6.3-astra","tokenUsage":{"usedTokens":222,"maxTokens":1000,"private":"hidden"},"turnTokenUsage":{"usageStatus":"complete","inputTokens":100,"outputTokens":85,"private":"hidden"}}','ptx','try-review')`);
  assert.equal(update().failed,0);
  assert.equal(read('index').child.child,true);
  assert.equal(read('index').child.native,false);
  const cold=read(hash('child'));
  assert.equal(cold.$turns[0].tokenUsage.usedTokens,222);
  assert.equal(cold.$turns[0].turnTokenUsage.inputTokens,100);
  assert.equal(cold.$turns[0].delegatedTaskId,'again');
  assert.equal(cold.$turns[0].providerThreadId,'ptx');
  const restored=conversation({threadId:'child',requests:cold});
  assert.equal(restored.contextUsedPct,null);
  assert.equal(restored.recentSteps[0].modelShort,'6.3-astra high');
  assert.equal(restored.recentSteps[0].modelUpstream,'auto/gpt-6.3-astra');
  assert.ok(!JSON.stringify(cold).includes('hidden'));
  db.exec(`UPDATE orchestration_v2_projection_threads SET payload_json=json_set(payload_json,'$.activeProviderThreadId','ptx') WHERE thread_id='child';
    UPDATE orchestration_v2_projection_provider_threads SET payload_json='{"contextUsage":{"usedTokens":333,"maxTokens":1000,"private":"hidden"}}' WHERE provider_thread_id='ptx';
    UPDATE orchestration_v2_projection_provider_turns SET payload_json=json_remove(payload_json,'$.tokenUsage') WHERE thread_id='child'`);
  update();
  const child=read(hash('child'));
  assert.equal(conversation({threadId:'child',requests:child}).contextUsedPct,33.3);
  assert.ok(!JSON.stringify(child).includes('hidden'));
  db.exec(`CREATE TABLE orchestration_v2_projection_turn_items(thread_id,type,status,provider_thread_id,ordinal,updated_at,payload_json);
    INSERT INTO orchestration_v2_projection_turn_items VALUES('child','compaction','completed','ptx',1,'2026-12-01T00:00:35Z','{}');
    INSERT INTO orchestration_v2_projection_turn_items VALUES('child','compaction','completed','other',2,'2026-12-01T00:00:50Z','{}')`);
  update();
  assert.equal(read(hash('child')).$turns[0].contextResetAt,start+35000);
  // A parent without a native reader must also survive paging and a cold restart.
  db.exec(`UPDATE orchestration_v2_projection_threads SET payload_json=json_remove(payload_json,'$.lineage')
    WHERE thread_id='child'`);
  update=collector(out,store);
  assert.equal(update().failed,0);
  const parent=read(hash('child'));
  assert.equal(read('index').child.ledger,true);
  assert.equal(read('index').child.child,undefined);
  assert.equal(read('index').child.native,false);
  assert.equal(parent.$turns[0].contextResetAt,start+35000);
  assert.equal(parent.$turns[0].effort,'high');
  assert.ok(!JSON.stringify(parent).includes('hidden'));
  assert.equal(conversation({threadId:'child',requests:parent,
    projection:{thread:{id:'child'},providerTurns:[]}}).totalTokens,185);
  fs.unlinkSync(path.join(out,hash('local'),hash('child')+'.json'));
  update=collector(out,store);
  assert.equal(update().failed,0);
  assert.deepEqual(read(hash('child')),parent);
  // A thin live row can provide a model name without the multi-model usage.
  db.exec(`UPDATE orchestration_v2_projection_provider_turns SET payload_json=json_set(payload_json,
    '$.turnTokenUsage.cachedInputTokens',5,'$.turnTokenUsage.models',json_array('one','two')) WHERE thread_id='child'`);
  assert.equal(update().failed,0);
  const multi=read(hash('child'));
  assert.equal(multi.$turns[0].turnTokenUsage.multiModel,true);
  assert.equal(conversation({threadId:'child',requests:multi,projection:{thread:{id:'child'},
    providerTurns:[{id:'v5',model:'gpt-6.3-astra'}]}}).sessionCostUsd,null);
  const thin={id:'v5',model:'gpt-6.3-astra',turnTokenUsage:{usageStatus:'complete',
    inputTokens:100,cachedInputTokens:5,outputTokens:85}};
  const liveCost=()=>conversation({threadId:'child',requests:multi,projection:{thread:{id:'child'},
    providerTurns:[thin]}}).sessionCostUsd;
  assert.equal(liveCost(),null);
  thin.turnTokenUsage.models=['gpt-6.3-astra'];
  assert.ok(liveCost()>0);
  db.exec("UPDATE orchestration_v2_projection_threads SET archived_at='now'");
  update();
  assert.deepEqual(read('index'),{});
});
