"""Run after npm run build. All requests are intercepted in a fresh Chromium context."""
from pathlib import Path
from urllib.parse import urlsplit
from playwright.sync_api import sync_playwright, expect
import json
import mimetypes
import re

dist = Path(__file__).resolve().parents[1] / "dist"
(dist.parent / ".work").mkdir(exist_ok=True)
html = """<!doctype html><html lang="zh-CN"><meta charset="utf-8">
<style>body{background:#ededed;font:14px system-ui}form{position:fixed;bottom:12px;left:50%;transform:translateX(-50%);width:min(820px,96%);background:white;border-radius:16px}textarea{margin:6px;border:none;resize:none}.footer{display:flex;align-items:center;padding:8px}.right{display:flex;flex:1;justify-content:flex-end;align-items:center;gap:8px}</style>
<form><div data-chat-composer-surface><textarea placeholder="输入消息"></textarea><div class="footer" data-chat-composer-footer="true"><button data-attach>[attach]</button><div data-t3-monitor-slot></div><div class="right"><div data-chat-composer-footer-controls="true"><button data-model>Test model</button></div></div></div></div></form>
<script type=module>
import {attach,watchThreads} from '/monitor/src/bridge.js';
import {acceptThread,acceptUsage,saveSettingsPatch,selectConversation,telemetryStore} from '/monitor/src/store/telemetryStore.js';
import {usageRequest,combineUsage} from '/monitor/src/telemetry.js';
import {MEASUREMENT_VERSION} from '/monitor/trajectory-metrics.mjs';
window.hostEscapes=0;
window.addEventListener('keydown', e=>{if(e.key==='Escape') window.hostEscapes++},true);
window.removeMonitor=attach(document.querySelector('form'));
window.failUsage=()=>acceptUsage('test',usageRequest(telemetryStore.getState()),{error:true});
window.rangeDuration=()=>telemetryStore.getState().customEndMs-telemetryStore.getState().customStartMs;
const now = Date.now();
window.switchThread=(id,usedTokens=12500) => acceptThread({
  thread:{id,title:'测试会话 '+id}, environmentId:'test',context:{usedTokens,maxTokens:50000},
  projection:{thread:{id},attempts:[{id:'a',runId:'r'}],messages:[{role:'assistant',runId:'r',createdAt:now-9500,text:'test'}],
    providerTurns:[{id:'t',runAttemptId:'a',model:'Test model',startedAt:now-10000,completedAt:now-1000,
      turnTokenUsage:{usageStatus:'complete',inputTokens:10000,cachedInputTokens:8100,outputTokens:850,reasoningTokens:250}}]}}
);
switchThread('A');
window.changeSettings=saveSettingsPatch;
window.longFamily=()=>{
  const unit=(id,n,offset)=>({
    thread:{id},projection:{thread:{id},providerTurns:Array.from({length:n},(_,i)=>({
      id:id+i,startedAt:now-(n-i+offset)*1000,status:'completed',
      model:'gpt-6.3-astra',selectedModel:'gpt-6.3-astra',effort:'high',
      turnTokenUsage:{usageStatus:'complete',inputTokens:10000,cachedInputTokens:9950,outputTokens:100}
    }))}
  });
  acceptThread({...unit('long',100,0),directory:new Map(),environmentId:'test',children:Array.from({length:10},(_,i)=>{
    const id='sub'+i;
    return {...unit(id,i===9?100:2,i===9?150:i*3),cascadeId:id,agentId:id,agentKind:'subagent',
      index:i+1,agentOrdinal:i+1};
  })});
};
window.watchFamily=async ()=>{
  const callbacks=new Map();
  const turn=(id,usedTokens)=>({id,model:'auto/gpt-6.3-astra',status:'completed',startedAt:now-usedTokens,
    tokenUsage:{usedTokens,maxTokens:10000},turnTokenUsage:{usageStatus:'complete',inputTokens:1000,cachedInputTokens:500,outputTokens:100}});
  const child={id:'B',title:'核对明细',status:'running',lineage:{parentThreadId:'A',relationshipToParent:'subagent'}};
  const main={id:'A',title:'测试主会话',status:'running'};
  const agent={id:'task',threadId:'A',childThreadId:'B',title:child.title,status:'running',startedAt:now-5000};
  const state={list:[main,child],A:{projection:{thread:main,providerTurns:[turn('a',7000)],subagents:[agent]}},
    B:{projection:{thread:child,providerTurns:[turn('b',5000),turn('c',3000)]}}};
  const registry={get:key=>state[key],subscribe:(key,fn)=>{callbacks.set(key,fn);return ()=>callbacks.delete(key)}};
  const retryKey=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(['A','provider','pt','retry'])));
  const original={...turn('original',7000),providerThreadId:'pt',
    matchKeys:[Array.from(new Uint8Array(retryKey),v=>v.toString(16).padStart(2,'0')).join('')]};
  Object.assign(state.A.projection.providerTurns[0],{providerThreadId:'pt',nativeTurnRef:{nativeId:'retry'}});
  window.retryReady=()=>{
    const c=telemetryStore.getState().telemetry.activeConversation;
    return !c.incomplete && c.totalTokens===1100 && c.stepCount===1 && c.recentSteps[0].turnId==='a';
  };
  const latest=state.A.projection.providerTurns[0];
  window.splitSessions=split=>{
    state.A.projection.providerTurns=split ? [
      {...latest,nativeThreadRef:{nativeId:'s2'}},
      {...latest,id:'original',nativeThreadRef:{nativeId:'s1'}},
    ] : [latest];
    callbacks.get('A')();
  };
  const originalFetch=window.fetch, originalInterval=window.setInterval, realNow=Date.now;
  let captured, cold=[state.B.projection.providerTurns[0]];
  const sample={source:'codex',modelKey:'gpt-6.3-astra',createdAtMs:Date.now()-3000,
    inputTokens:500,cacheReadTokens:500,outputTokens:100,measurementVersion:MEASUREMENT_VERSION,
    isComplete:true,speedSampleEligible:true,totalDurationSec:3,nativeTtftSec:1,totalTokPerSec:50};
  window.fetch=async url=>{
    if (url.pathname.endsWith('/index.json')) return Response.json({
      A:{ledger:true,stepCount:1,revision:'parent'},
      B:{child:true,stepCount:cold.length,revision:'child'+cold.length},
      D:{child:true,stepCount:2,revision:'history'}});
    if (url.search.includes('revision=parent')) return Response.json({$turns:[original]});
    if (url.search.includes('revision=child')) return Response.json({$turns:cold,c: [sample]});
    return originalFetch(url);
  };
  window.setInterval=(fn,delay,...args)=>{
    if (delay===10000) captured=fn;
    return originalInterval(fn,delay,...args);
  };
  window.aggSpeed=()=>telemetryStore.getState().telemetry.activeConversation.aggregated.latestTokPerSec;
  window.expireChild=()=>{Date.now=()=>realNow()+130000;captured()};
  window.catchUp=()=>{
    cold=[turn('b',5000),turn('c',3000),turn('d',2000)];
    telemetryStore.setState(s=>({refresh:s.refresh+1}));
  };
  window.restartChild=()=>{
    const restarted=realNow();
    Date.now=()=>restarted+1000;
    child.status='running';child.activityRunStartedAt=restarted;
    state.list=[main,child];callbacks.get('list')();
  };
  window.childApproval=count=>{
    child.pendingApprovalCount=count;
    state.list=[main,child];callbacks.get('list')();
  };
  window.renumber=rolled=>{
    const parent=state.A.projection;
    parent.subagents=[{id:'earlier',threadId:'A',childThreadId:'E',status:'completed',runId:'old'},agent];
    parent.runs=[{id:'old',status:rolled?'rolled_back':'completed'}];
    callbacks.get('A')();
  };
  window.openHistory=()=>{
    const parent={id:'C',title:'另一会话'};
    state.C={projection:{thread:parent,providerTurns:[turn('e',8000)]}};
    state.list=[main,child,parent,{id:'D',title:'历史子代理',lineage:{...child.lineage,parentThreadId:'C'}}];
    callbacks.get('list')();
  };
  window.pick=selectConversation;
  window.hasHistory=()=>telemetryStore.getState().telemetry.conversations.some(c=>c.cascadeId==='C');
  window.hasSubscription=id=>callbacks.has(id);
  window.stepCount=id=>{
    const c=telemetryStore.getState().telemetry.activeConversation;
    return c.cascadeId===id && !c.loading ? c.stepCount : null;
  };
  const dispose=watchThreads({current:{registry,details:{threadAtom:({threadId})=>threadId},
    shells:{environmentThreadsAtom:()=> 'list'},environmentId:'test',thread:main,projection:state.A.projection}});
  window.setInterval=originalInterval;
  window.advanceChild=()=>{Date.now=realNow;state.B.projection.providerTurns.push(turn('d',2000));callbacks.get('B')()};
  window.stopChild=()=>{
    agent.status=child.status='completed';state.list=[main,child];
    state.B.projection={...state.B.projection,providerTurns:state.B.projection.providerTurns.slice(-1)};
    callbacks.get('A')();
  };
  window.closeFamily=()=>{dispose();window.fetch=originalFetch;Date.now=realNow;return callbacks.size};
};
window.showSummary=(count=0,subs=0,modelKey='auto/gpt-6.3-astra',history='ready')=>{
  const directory=new Map(Array.from({length:count},(_,i)=>['bg'+i,
    {cascadeId:'bg'+i,isRunning:true,runningSubagentCount:i===0?subs:0}]));
  const row=(offset,cache,out,ttft,seconds)=>({
    source:'codex',modelKey,effort:'high',createdAtMs:now-offset,
    inputTokens: 10000 - cache, cacheReadTokens:cache,outputTokens:out,
    measurementVersion:MEASUREMENT_VERSION,isComplete:true,speedSampleEligible:true,
    totalDurationSec:ttft+seconds,nativeTtftSec:ttft,totalTokPerSec:out/seconds
  });
  const turns=[{id:'old',status:'completed',startedAt:now-20000},{id:'t',status:'completed',startedAt:now-10000}];
  const requests={t:[row(10000,9000,600,4,3)]};
  if (history==='ready' || history==='partial') Object.assign(requests,{$turns:turns,old:[row(20000,6000,200,2,5)]});
  const children=history==='partial' ? [{cascadeId:'failed',agentId:'failed',index:1,
    requests:{$turns:[{id:'f',status:'failed',turnTokenUsage:{usageStatus:'unavailable'}}]}}] : [];
  acceptThread({directory,thread:{id:'A',stepCount:2},historyPending:history==='loading',
    environmentId:'test',context:{usedTokens:10600,maxTokens:50000},requests,children,
    projection:{thread:{id:'A'},providerTurns:turns.slice(-1)}});
};
window.showBreakdown=(input,localInput)=>{
  const reply=250, cached=8000, id='A';
  const record=n=>({source:'codex',inputTokens:n-cached,cacheReadTokens:cached,outputTokens:reply,
    createdAtMs:now-20000+n,totalDurationSec:1,isComplete:true,
    contextBreakdown:{toolResultsTokens:n-5000,chatTokens:2600,systemPromptTokens:1100,
      userRulesTokens:400,systemToolsTokens:300,skillsTokens:250,mcpToolsTokens:200,userInputTokens:150}});
  acceptThread({thread:{id},environmentId:'test',context:{usedTokens:input+reply,maxTokens:50000,
    inputTokens:input,cachedInputTokens:cached,outputTokens:reply},
    requests:{t:localInput===10000?[record(10000)]:[record(10000),record(localInput)]},
    projection:{thread:{id},providerTurns:[{id:'t',model:'Test model',status:'running',startedAt:now-12000}]}});
};
window.showHistory=source=>{
  const legacy=source==='codex', id='A', key=legacy?'$history':'t';
  const row={source,createdAtMs:now-10000,isComplete:true,cacheReadTokens:8000,inputTokens:2000,
    outputTokens:500,limitTokens:30000,historyProviderId:legacy?'p':undefined,contextMatched:!legacy,
    contextBreakdown:legacy?{toolResultsTokens:8000,userInputTokens:2000}:
      {totalTokens:9000,toolResultsTokens:8000,userInputTokens:1000}};
  acceptThread({thread:{id},environmentId:'test',requests:{[key]:[row]},
    context:legacy?null:{usedTokens:10500,maxTokens:50000},
    projection:{thread:{id,activeProviderThreadId:'p'},
      providerTurns:legacy?[]:[{id:key,providerThreadId:'p',status:'completed'}]}});
};
window.usageClock=+new Date(2026,11,30,18,37,21,234);
const requestUsage=()=>usageRequest(telemetryStore.getState(),window.usageClock);
window.pendingUsage=()=>acceptUsage('test',requestUsage(),{isPending:true});
window.emptyUsage=()=>acceptUsage('test',requestUsage(),{data:{buckets:[]}});
window.blockedUsage=()=>acceptUsage('test',requestUsage(),combineUsage([
  {isPending:true},{data:{accessRequests:[{}]}},{data:{buckets:[]}}]));
window.showUsage=(costUsd=0.42,overrides={},extra=[])=>{
  const req=requestUsage();
  const date=new Date(req.range.key==='24h' ? req.range.startMs+17*3600000 : req.range.endMs);
  if (req.range.key!=='24h') date.setMinutes(0,0,0);
  const base={day:req.input.untilDay,hourStart:date.toISOString(),provider:'test',model:'Test model',
    records:4,costUsd,totals:{uncachedInputTokens:7000,cachedInputTokens:3000,outputTokens:1000}};
  acceptUsage('test',req,{data:{buckets:[overrides,...extra].map(row=>({...base,...row}))}});
};
telemetryStore.subscribe(s=>s.selectedTimeRange,()=>showUsage(),{immediate:false});
</script></html>"""

updates=[]
upgrade_probe=None
initial_version=json.loads((dist/'monitor/package.json').read_text())['version']
def intercept(route):
    url = urlsplit(route.request.url)
    if url.hostname=='127.0.0.1' and url.path=='/t3-monitor/update':
        headers={'Access-Control-Allow-Origin':'http://localhost','Access-Control-Allow-Headers':'X-Monitor-Action, X-Monitor-Token'}
        if route.request.method=='OPTIONS':
            return route.fulfill(status=204,headers=headers)
        assert route.request.headers['x-monitor-token']=='f'*64
        if upgrade_probe:
            return route.fulfill(headers=headers,json={'status':'upToDateMsg','version':'2.3.3'})
        if narrow_update_probe:
            if route.request.headers['x-monitor-action']=='check':
                expect(check).to_have_text('Checking…')
                check_toolbar()
                return route.fulfill(headers=headers,json={'status':'available','version':'2.3.4','id':'a'*64})
            expect(check).to_have_text('Updating…')
            check_toolbar()
            return route.fulfill(headers=headers,json={'status':'updateDirty'})
        updates.append(route.request.headers['x-monitor-action'])
        if updates[-1]=='install-'+'a'*64:
            expect(check).to_be_disabled()
            expect(reset).to_be_disabled()
            expect(check).to_have_class(re.compile('is-updating'))
            expect(check).to_have_css('opacity','1')
        return route.fulfill(headers=headers,json=[{'status':'upToDateMsg','version':initial_version},
            {'status':'available','version':'2.3.4','id':'a'*64},{'status':'updateDirty'},
            {'status':'available','version':'2.3.5','id':'b'*64},{'status':'updateReady','version':'2.3.5'},
            {'status':'available','version':'2.3.7','id':'c'*64},{'status':'updateReady','version':'2.3.7'}][len(updates)-1])
    if url.hostname != "localhost":
        return route.abort()
    if url.path=='/monitor/maintenance.json':
        return route.fulfill(json={'port':43187,'token':'f'*64})
    if url.path == "/":
        return route.fulfill(body=html,content_type="text/html")
    if upgrade_probe and url.path=='/monitor/package.json' and url.query:
        return route.fulfill(json={'bundle':'monitor-'+upgrade_probe,'version':'2.3.3'})
    if url.path in ['/monitor-incompatible/src/host.js','/monitor-delayed/src/host.js']:
        bundle=url.path.split('/')[1]
        probe="export const queryKey=undefined;" if bundle=='monitor-incompatible' else \
            "await new Promise(resolve=>window.finishImport=resolve);"
        return route.fulfill(content_type='text/javascript',body="export * from '/monitor/src/host.js';"+
            "export const manifest={version:'2.3.3',bundle:'"+bundle+"'};"+
            "export function onUpgrade(){window.probeActivated=true;}"+probe)
    if url.path.startswith('/monitor/local/'):
        if url.path.endswith('/index.json'):
            return route.fulfill(json={'D':{'child':True,'stepCount':2,'revision':'history'}})
        return route.fulfill(json={'$turns':[{'id':'v1','status':'completed','startedAt':10},
                                             {'id':'v2','status':'completed','startedAt':20}]})
    if url.path.startswith('/monitor-hot') or (url.path=='/monitor/package.json' and url.query):
        build='monitor-hot'+str(len(updates))
        if url.path.endswith('/package.json'):
            return route.fulfill(json={**json.loads((dist/'monitor/package.json').read_text()),
                'bundle':build,'version':'2.3.'+str(len(updates))})
        path=(dist/'monitor'/url.path.split('/',2)[2]).resolve()
    else:
        path = (dist / url.path.lstrip("/")).resolve()
    if path.is_relative_to(dist) and path.is_file():
        mime = "text/javascript" if path.suffix in [".mjs",".js"] else mimetypes.guess_type(path)[0]
        return route.fulfill(path=path,content_type=mime)
    route.abort()

with sync_playwright() as p:
    browser = p.chromium.launch()
    page = browser.new_page(locale="zh-CN",viewport={"width":1160,"height":860})
    page.set_default_timeout(3500)
    errors=[]
    page.on('pageerror',lambda e: (errors.append(e),print(e.stack)))
    page.on('console',lambda e: print(e.text) if e.type=='error' else None)
    narrow_update_probe=False
    page.route("**/*",intercept)
    page.add_init_script("""localStorage.setItem('t3-monitor.preferences.v1',
        JSON.stringify({overviewMetrics:['context_usage','session_tokens'],
          topbarCapsuleSlots:['cost'],stepTableColumns:['step','duration']}))""")
    page.goto("http://localhost/")
    # Exercise the installed frontend's font when available, without depending on its hash.
    inter=next((dist/'assets').glob('inter-latin-wght-normal-*.woff2'),None)
    if inter:
        page.add_style_tag(content='@font-face{font-family:InterTest; font-weight:100 900; src:url("/assets/'+inter.name+'")}')
    page.add_style_tag(content="""
        .footer { --font-sans: InterTest, "Segoe UI", sans-serif }
        [data-model] { font: 500 14px var(--font-sans) }
    """)
    cap=page.locator(".wm-capsule-btn")
    panel=page.locator(".wm-popover-panel")
    cap.wait_for()
    slot=page.locator('[data-t3-monitor-slot]')
    assert slot.locator('xpath=ancestor::*[@data-chat-composer-footer="true"]').count()==1
    assert page.locator('[data-t3-monitor-slot] ~ .right [data-model]').count()==1
    page.wait_for_timeout(300)
    print(cap.inner_text())
    slots=cap.locator('.wm-cap-slot:visible')
    assert slots.count()==4, cap.inner_text()
    page.evaluate("document.fonts.ready")
    if inter:
        assert page.evaluate("document.fonts.check('500 13px InterTest')")
    def family(el):
        return el.evaluate("el=>getComputedStyle(el).fontFamily")
    slot.evaluate("el=>el.style.setProperty('--font-sans','initial')")
    assert family(cap)==family(slot)
    slot.evaluate("el=>el.style.removeProperty('--font-sans')")
    labels=slot.locator('.wm-multi-label:visible,.wm-slot-text:visible')
    assert labels.count()==5
    model_family=family(page.locator('[data-model]'))
    for label in labels.all():
        assert family(label)==model_family
        expect(label).to_have_css('font-size','13px')
        expect(label).to_have_css('font-weight','500')
        expect(label).to_have_css('letter-spacing','normal')
        expect(label).to_have_css('font-variant-numeric','tabular-nums')
    expect(cap).to_have_css('height','26px')
    expect(cap.locator('.wm-ring-svg')).to_have_css('width','15px')
    expect(cap.locator('.wm-sep:visible').first).to_have_css('height','12px')
    # Measure long labels in a hidden copy of the widget, including rolling digits.
    assert cap.evaluate("""async btn=>{
      const {patchCapsuleOdometerText}=await import('/monitor/src/components/widgets/CapsuleBarWidget.js');
      const probe=btn.cloneNode(true);
      probe.style.cssText='position:absolute;visibility:hidden';
      btn.after(probe);
      const width=btn.offsetWidth;
      try {
        const values=['123.4 t/s','100.0s','99.9%','100%'];
        const texts=[...probe.querySelectorAll('.wm-cap-slot:not([hidden]) .wm-slot-text')];
        if(texts.length!==values.length) return false;
        for(const modernUi of [false,true]){
          for(const [i,text] of texts.entries()){
            patchCapsuleOdometerText(text,values[i],{modernUi,animate:false});
            if(text.scrollWidth>text.clientWidth || text.parentElement.scrollWidth>text.parentElement.clientWidth) return false;
          }
          if(probe.offsetWidth!==width) return false;
        }
        return true;
      } finally {probe.remove()}
    }""")
    height=page.locator('.footer').bounding_box()['height']
    page.set_viewport_size({"width":330,"height":840})
    expect(slots).not_to_have_count(4)
    assert slots.count()<4
    page.set_viewport_size({"width":1160,"height":860})
    expect(slots).to_have_count(4)
    assert slots.count()==4 and page.locator('.footer').bounding_box()['height']==height
    def edges(element=panel):
        return element.evaluate("""async el=>{
          await new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)));
          const {left,right,bottom}=el.getBoundingClientRect();
          return [left,right,bottom];
        }""")
    def center(rect):
        return (rect[0]+rect[1])/2
    def capsule_center():
        return cap.evaluate("el=>{const r=el.getBoundingClientRect();return (r.left+r.right)/2}")
    tip=page.locator('.wm-hover-tip')
    page.evaluate('showSummary(1,1)')
    cap.hover()
    tip.wait_for()
    page.wait_for_timeout(300)
    hovered=edges(tip)
    hover_center=capsule_center()
    assert abs(center(hovered)-hover_center)<1
    page.screenshot(path=str(dist.parent / ".work" / "hover.png"))
    page.evaluate('showSummary()')
    assert edges(tip)==hovered and capsule_center()!=hover_center
    page.evaluate("switchThread('A')")
    cap.click()
    panel.wait_for()
    def shot(name):
        page.wait_for_timeout(420)
        page.screenshot(path=str(dist.parent / ".work" / (name+".png")))
        print(name,panel.inner_text()[:320])
    shot("overview")
    def check_fixed_metrics():
        assert slots.evaluate_all("els=>els.map(el=>el.dataset.metric)") == ['tps','ttft','cache_hit','context']
        headers=panel.locator('.steps-data-table:visible thead th[data-col]')
        expect(headers).to_have_count(6)
        assert headers.evaluate_all("els=>els.map(el=>el.dataset.col)") == ['time','model','tps','ttft','cache','cost']
    table=panel.locator('.steps-data-table:visible')
    badges=table.locator('button.agent-badge')
    def check_agent_run(label):
        expect(badges.first).to_have_text(label)
        expect(badges.nth(1)).to_have_text(label)
        expect(badges.first).to_have_css('font-weight','600')
        expect(badges.nth(1)).to_have_css('font-weight','500')

    def check_agent_column(label='代理'):
        expect(table.locator('th[data-col="agent"]')).to_have_text(label)
        assert table.evaluate("""table=>{
          const center=el=>{const r=el.getBoundingClientRect();return r.left+r.width/2};
          const headings=Array.from(table.tHead.rows[0].cells,c=>c.dataset.col);
          if(headings.join()!=='agent,time,model,tps,ttft,cache,cost')return false;
          const axis=center(table.querySelector('th[data-col=time] .step-th-label'));
          for(const row of table.tBodies[0].rows){
            if(row.classList.contains('step-vspacer')){
              if(row.cells[0].colSpan!==headings.length)return false;
              continue;
            }
            if(Array.from(row.cells,c=>c.dataset.col).join()!==headings.join())return false;
            if(row.classList.contains('step-vsizer'))continue;
            const badge=row.cells[0].querySelector('button.agent-badge');
            if(!badge || badge.offsetWidth>row.cells[0].clientWidth)return false;
            if(Math.abs(center(row.cells[1].querySelector('span'))-axis)>0.75)return false;
          }
          return true;
        }""")
    check_fixed_metrics()
    assert '25%' in panel.inner_text() and '81%' in panel.inner_text()
    assert 'Test model' in panel.inner_text()
    summary=panel.locator('.session-summary-panel')
    summary_labels=summary.locator('.cell-label')
    def check_summary_layout(columns):
        assert summary.evaluate("""(panel, columns)=>{
          const grid=panel.querySelector('.telemetry-matrix');
          const style=getComputedStyle(grid);
          const cells=[...grid.children];
          const centered=el=>Math.abs(el.getBoundingClientRect().left+
              el.getBoundingClientRect().width/2-el.parentNode.getBoundingClientRect().left-
              el.parentNode.getBoundingClientRect().width/2)<1;
          return cells.length===4 && new Set(cells.map(el=>el.offsetLeft)).size===columns &&
            (style.backgroundImage.match(/linear-gradient/g)||[]).length===(columns===4?3:2) &&
            cells.every(cell=>getComputedStyle(cell).boxShadow==='none' &&
              getComputedStyle(cell).backgroundColor==='rgba(0, 0, 0, 0)' &&
              [...cell.children].every(centered) &&
              [...cell.querySelectorAll('.cell-label,.cell-num,.cell-value')].every(el=>el.scrollWidth<=el.clientWidth+1));
        }""",columns)
    check_summary_layout(4)
    expect(summary_labels).to_have_text(['速度','首字','缓存','费用'])
    values=summary.locator('.cell-num')
    for state,hint in [('loading','正在加载会话历史'),('gap','会话历史不完整')]:
        page.evaluate("state=>showSummary(0,0,undefined,state)",state)
        expect(values).to_have_text(['—']*4)
        expect(summary.locator('.cell-value').first).to_have_attribute('title',re.compile(hint))
        expect(summary.locator('.cell-value').last).to_have_attribute('title',re.compile('已计价小计'))
    page.evaluate("showSummary(0,0,undefined,'partial')")
    expect(summary_labels).to_have_text(['速度','首字','缓存','费用'])
    expect(values).to_have_text(['120','3.0','75%','$0.078'])
    expect(summary.locator('.cell-value').nth(2)).to_have_attribute('title',re.compile('已排除 1 条'))
    expect(summary.locator('.cell-value').last).to_have_attribute('title',re.compile('1 条记录无法计价'))
    check_summary_layout(4)
    shot('summary-partial')
    page.evaluate("changeSettings({language:'en-US'})")
    expect(summary_labels).to_have_text(['Speed','TTFT','Cache','Cost'])
    expect(summary.locator('.cell-value').last).to_have_attribute('title',re.compile('Unpriced records: 1'))
    check_summary_layout(4)
    page.set_viewport_size({"width":390,"height":740})
    shot('summary-partial-narrow')
    check_summary_layout(2)
    page.set_viewport_size({"width":1160,"height":860})
    page.evaluate("changeSettings({language:'zh-CN'})")
    page.evaluate('showSummary()')
    expect(summary_labels).to_have_text(['速度','首字','缓存','费用'])
    expect(summary.locator('.cell-value[title]')).to_have_count(0)
    expect(values.nth(0)).to_have_text('120')
    expect(values.nth(1)).to_have_text('3.0')
    expect(values.nth(2)).to_have_text('75%')
    expect(values.nth(3)).to_have_text('$0.078')
    expect(panel.locator('.step-model-name:visible').first).to_have_text('6.3-astra high')
    shot('session-summary')
    single_width=panel.bounding_box()['width']
    page.evaluate("""async ()=>{
      const {acceptThread}=await import('/monitor/src/store/telemetryStore.js');
      const thread={id:'solo',title:'独立任务',status:'running',modelSelection:{model:'auto/gpt-6.3-astra'}};
      acceptThread({thread,environmentId:'test',directory:new Map(),projection:{thread,providerTurns:[]}});
    }""")
    activity=panel.locator('.live-task-card:visible')
    expect(activity.locator('.panel-title,.agent-badge,.live-activity-progress')).to_have_count(0)
    expect(activity.locator('.live-task-title')).to_have_text('独立任务')
    expect(activity.locator('.live-sub-toggle')).to_be_hidden()
    expect(activity.locator('.live-activity-detail')).to_have_text('6.3-astra')
    expect(activity.locator('.live-activity-phase')).to_have_text('运行中')
    expect(activity.locator('.live-activity-phase')).to_be_hidden()
    expect(activity.locator('.live-activity-dot')).to_be_visible()
    assert '步' not in activity.inner_text()
    def check_activity_layout(card, *, children, long_model=False):
        main=card.locator('.live-task-main-row')
        title=main.locator('.live-task-title')
        model=main.locator('.live-activity-detail')
        name=model.locator('.live-model-name')
        effort=model.locator('.live-model-effort')
        toggle=main.locator('.live-sub-toggle')
        expect(effort).to_have_text('high')
        assert model.get_attribute('title')==model.text_content()
        assert name.evaluate('el=>el.scrollWidth>el.clientWidth+1')==long_model
        assert title.evaluate('el=>el.clientWidth>0 && el.scrollWidth>el.clientWidth')
        def mid(box):
            return box['y']+box['height']/2
        line,detail=title.bounding_box(),model.bounding_box()
        narrow=page.viewport_size['width']==390
        if narrow:
            assert detail['y']>=line['y']+line['height']-1 and abs(line['x']-detail['x'])<1
        else:
            assert abs(mid(line)-mid(detail))<2 and line['x']+line['width']<detail['x']
        assert effort.evaluate('el=>el.getBoundingClientRect().right<=el.parentElement.getBoundingClientRect().right+1')
        row=main.bounding_box()
        assert abs(mid(main.locator('.live-activity-elapsed').bounding_box())-mid(row))<1
        dot=main.locator('.live-activity-dot').bounding_box()
        assert abs(mid(dot)-mid(line))<1 and dot['x']+dot['width']<line['x']
        assert main.evaluate('el=>el.scrollWidth<=el.clientWidth+1')
        if children:
            label=toggle.locator('.live-sub-toggle-label')
            expect(label).to_be_visible()
            child=label.bounding_box()
            expect(toggle.locator('[data-icon-name=branch]')).to_be_visible()
            assert abs(mid(child)-mid(line))<2 and child['x']>line['x']+line['width']
            if not narrow:
                assert child['x']+child['width']<detail['x']
        else:
            expect(toggle).to_be_hidden()
            if not narrow:
                assert abs(mid(line)-mid(row))<1
    # The running-count hover and pinned view share the overview's activity rows.
    cap.click()
    expect(panel).to_be_hidden()
    page.evaluate("""async ()=>{
      const {acceptThread}=await import('/monitor/src/store/telemetryStore.js');
      const modelSelection={model:'auto/gpt-6.3-astra',options:[{id:'reasoningEffort',value:'high'}]};
      const thread={id:'floating',title:'检查长会话的上下文与用量统计以及主会话和子代理的明细对齐',
        modelSelection,status:'running'};
      const other={cascadeId:'other',title:'后台会话',isRunning:true,isMainRunning:false,
        modelSelection:{model:'gemini-helium-xhigh'},runningSubagentCount:1,subagentCount:2,
        subagents:[false,true].map((isRunning,i)=>({cascadeId:'background'+i,index:i+1,isRunning,
          modelSelection,role:i?'复查未提交的会话改动':'核对上下文比例',startedAtMs:Date.now()-143000}))};
      const directory=new Map([['other',other],[thread.id,{cascadeId:thread.id}]]);
      window.floatActivity=approval=>acceptThread({thread:{...thread,pendingApprovalCount:approval?1:0},
        children:approval?[{cascadeId:'done',agentId:'done',index:1,isRunning:false}]:[],
        directory,environmentId:'test',projection:{thread,providerTurns:[]},context:{usedTokens:6500,maxTokens:50000}});
      floatActivity(false);
    }""")
    multi=page.locator('.wm-multi-panel')
    multi_btn=page.locator('.wm-multi-btn')
    multi_btn.hover()
    expect(multi).to_be_visible()
    expect(multi.locator('.wm-pin-badge')).to_be_hidden()
    page.keyboard.press('Escape')
    expect(multi).to_be_hidden()
    assert page.evaluate('hostEscapes')==0
    multi_btn.click()
    expect(multi.locator('.wm-pin-badge')).to_be_visible()
    current=multi.locator('.live-task-card:has(.wm-session-tag:visible)')
    background=multi.locator('.live-task-card').filter(has_text='后台会话')
    toggle=background.locator('.live-sub-toggle')
    expect(toggle).to_have_text('1/2')
    expect(toggle).to_have_accessible_name('子代理 1/2')
    expect(toggle.locator('[data-icon-name=branch]')).to_be_visible()
    expect(background.locator('.live-task-main-row.is-waiting-children .live-activity-phase')).to_be_visible()
    expect(background.locator('.live-sub-row:visible')).to_have_count(2)
    expect(current.locator('.live-activity-phase')).to_be_hidden()
    expect(current.locator('.wm-task-metrics:visible')).to_have_text('13%')
    for width in (1160,390):
        page.set_viewport_size({'width':width,'height':860})
        edges(multi)
        check_activity_layout(current,children=False)
        expect(background.locator('.live-task-title-wrap .live-sub-toggle')).to_be_visible()
        assert '13%' in current.locator('.live-task-main-row').get_attribute('title')
        multi.screenshot(path=str(dist.parent/'.work'/f'floating-{width}.png'))
    page.set_viewport_size({'width':330,'height':860})
    page.evaluate("changeSettings({language:'en-US',fontScale:'xl'})")
    page.evaluate('floatActivity(true)')
    expect(current.locator('.live-activity-phase:visible')).to_have_text('Awaiting approval')
    expect(current.locator('.live-sub-toggle:visible')).to_have_text('1')
    edges(multi)
    multi.screenshot(path=str(dist.parent/'.work'/'floating-en.png'))
    assert multi.evaluate("""el=>[el,...el.querySelectorAll('.wm-multi-header,.live-task-main-row,.live-task-meta,.is-awaiting .live-activity-phase')]
        .every(node=>node.scrollWidth<=node.clientWidth+1)""")
    page.evaluate("changeSettings({language:'zh-CN',fontScale:'md'})")
    page.set_viewport_size({'width':1160,'height':860})
    toggle.click()
    expect(background.locator('.live-sub-row:visible')).to_have_count(0)
    background.locator('.live-task-title').click()
    expect(multi).to_be_hidden()
    expect(panel).to_be_visible()
    assert page.evaluate("async ()=>(await import('/monitor/src/store/telemetryStore.js')).telemetryStore.getState().selectedConversationId")=='other'
    # Check rendered text, not cell boxes. A little padding can cross the fold.
    view=panel.locator('.overview-merged-stack:visible')
    def check_first_page(case):
        result=view.evaluate("""el=>{
          const edge=el.getBoundingClientRect().bottom;
          const range=document.createRange();
          // The toolbar can wrap on narrow screens. Check each line separately.
          for(const header of el.querySelectorAll('.steps-panel-header,.steps-data-table thead')){
            const text=document.createTreeWalker(header,NodeFilter.SHOW_TEXT);
            while(text.nextNode()){
              if(!text.currentNode.data.trim()) continue;
              range.selectNodeContents(text.currentNode);
              for(const r of range.getClientRects()){
                if(r.width && r.top<edge && r.bottom>edge)
                  return {header:text.currentNode.data,top:r.top,bottom:r.bottom,edge};
              }
            }
          }
          const rows=el.querySelectorAll('.steps-data-table tbody tr:not(.step-vsizer,.step-vspacer)');
          let complete=0;
          for(const row of rows){
            const box=row.getBoundingClientRect();
            if(box.top>=edge) break;
            if(getComputedStyle(row).clipPath!=='none') return 'hidden row';
            const text=document.createTreeWalker(row,NodeFilter.SHOW_TEXT);
            let top=Infinity,bottom=-Infinity;
            while(text.nextNode()){
              if(!text.currentNode.data.trim()) continue;
              range.selectNodeContents(text.currentNode);
              for(const r of range.getClientRects()){
                if(!r.width || !r.height) continue;
                top=Math.min(top,r.top);
                bottom=Math.max(bottom,r.bottom);
              }
            }
            if(top<edge && bottom>edge) return {row:complete+1,top,bottom,edge};
            if(bottom<=edge && top<bottom) complete++;
          }
          const inset=parseFloat(el.style.getPropertyValue('--overview-inset-adjust')||0);
          if(el.scrollTop || Math.abs(inset)>2) return {inset,scrollTop:el.scrollTop};
          return complete;
        }""")
        assert isinstance(result,int), (case,result)
        return result

    for width in (1160,390):
        page.set_viewport_size({"width":width,"height":860})
        for count,extra in [(-1,0),(-1,1),(0,0),(1,0),(2,0),(1,1),(5,0),(8,2),(13,0)]:
            page.evaluate("""async ([count,extra])=>{
              const {acceptThread}=await import('/monitor/src/store/telemetryStore.js');
              // Keep the manual expansion preference local to the toggle test.
              const now=Date.now(), id=count===1 && !extra?'layout-toggle':'layout';
              const modelSelection={model:'auto/gpt-6.3-astra',options:[{id:'reasoningEffort',value:'high'}]};
              const thread={id,title:'检查长会话的上下文与用量统计以及主会话和子代理的明细对齐',modelSelection,status:count<0?'idle':'running'};
              const directory=new Map([[id,{cascadeId:id,title:thread.title}]]);
              for(let i=0;i<extra;i++){
                const other='other'+i;
                directory.set(other,{cascadeId:other,title:'hi',isRunning:true,modelSelection});
              }
              // An idle parent can have a completed child while another session runs.
              const childCount=count<0 ? extra : count;
              const runningChildren=count>0 && count<5;
              const children=Array.from({length:childCount},(_,i)=>{
                const id='layout-child'+i;
                return {cascadeId:id,agentId:id,index:i+1,isRunning:runningChildren,agentKind:'subagent',
                  role:'核对窄屏下长标题的截断位置',thread:{id,modelSelection:i?modelSelection:{model:'gemini-helium-xhigh'}},
                  projection:{thread:{id},providerTurns:runningChildren?[]:[{id:'sub'+i,status:'completed',
                    startedAt:now-(3+i)*5000,model:modelSelection.model,
                    tokenUsage:{usedTokens:(20+i)*1000,maxTokens:100000},
                    turnTokenUsage:{usageStatus:'complete',inputTokens:1000,cachedInputTokens:900,outputTokens:200}}]}};
              });
              const size=count===13?160:24;
              const providerTurns=Array.from({length:size},(_,i)=>({id:'layout'+i,status:'completed',
                model:modelSelection.model,startedAt:now-(size-i)*5000,
                turnTokenUsage:{usageStatus:'complete',inputTokens:1000,cachedInputTokens:900,outputTokens:200}}));
              acceptThread({thread,directory,environmentId:'test',children,projection:{thread,providerTurns},
                context:{usedTokens:78200,maxTokens:258400}});
            }""",[count,extra])
            edges()
            if count>=0:
                expect(activity).to_have_count(extra+1)
                current=activity.filter(has_text='检查长会话')
                check_activity_layout(current,children=count>0)
            if 0<count<5:
                expect(activity.first.locator('.live-sub-model:visible')).to_have_text('helium xhigh')
                expect(activity.first.locator('.live-activity-detail')).to_have_text('6.3-astra high')
            if count>=5:
                expect(current.locator('.live-sub-toggle')).to_have_attribute('aria-expanded','false')
                group=panel.locator('.ctx-pill-group:visible')
                assert group.evaluate("""el=>el.scrollWidth<=el.clientWidth+1 &&
                    [...el.children].every(p=>p.offsetTop===el.firstChild.offsetTop)""")
                if width==1160:
                    if count==5:
                        expect(group.locator('.is-more-toggle')).to_have_count(0)
                    else:
                        expect(group.locator('.is-more-toggle')).to_have_text('+'+str(count-5))
            if extra:
                expect(panel.locator('.live-activity-list.panel:visible')).to_have_count(1)
                others=activity.filter(has_not_text='检查长会话')
                expect(others.locator('.live-task-title')).to_have_text(['hi']*extra)
                expect(others.locator('.live-sub-toggle:visible')).to_have_count(0)
            assert check_first_page((width,count,extra))>0, (width,count,extra)
            assert abs(panel.bounding_box()['height']-620)<1
            if count<0:
                expect(activity).to_have_count(extra)
                if extra:
                    expect(panel.locator('.ctx-agent-pill:visible')).to_have_count(3)
                # With fewer cards and very large text, padding alone can run
                # out halfway through a line. Sweep a full row at the fold.
                page.set_viewport_size({'width':width,'height':1060})
                modules=view.locator('.overview-modules-host')
                for font in ('sm','lg','xl'):
                    page.evaluate("fontScale=>changeSettings({language:'en-US',fontScale})",font)
                    offsets=range(44) if font=='xl' and not extra and width==1160 else (0,11,23)
                    for offset in offsets:
                        modules.evaluate("(el,n)=>el.style.paddingTop=(2+n)+'px'",offset)
                        edges()
                        case=('idle',width,extra,font,offset)
                        complete=check_first_page(case)
                        # Large type plus background activity can push the table
                        # below the fold on phones. All other cases must show data.
                        if width==1160 or not extra or font=='sm':
                            assert complete>0, case
                    modules.evaluate("el=>el.style.removeProperty('padding-top')")
                page.evaluate("changeSettings({language:'zh-CN',fontScale:'md'})")
                page.set_viewport_size({'width':width,'height':860})
                edges()
            if count==1 and not extra and width==1160:
                # One running parent and one collapsed child, as on first open.
                current.locator('.live-sub-toggle').click()
                expect(current.locator('.live-sub-row:visible')).to_have_count(0)
                cap.click()
                expect(panel).to_be_hidden()
                page.set_viewport_size({'width':width,'height':1040})
                page.evaluate('document.documentElement.style.zoom=1.25')
                cap.click()
                expect(panel).to_be_visible()
                for zoom in (1.25,1.3,1.425):
                    page.evaluate('z=>document.documentElement.style.zoom=z',zoom)
                    edges()
                    assert check_first_page(('collapsed',zoom))==5
                    assert abs(panel.bounding_box()['height']/zoom-620)<1
                page.evaluate("document.documentElement.style.removeProperty('zoom')")
                page.set_viewport_size({'width':width,'height':860})
                edges()
                # Vary only the space above the table. Cover both directions of
                # correction, including a change that leaves the content box intact.
                modules=view.locator('.overview-modules-host')
                adjustments=[]
                for offset in range(0,36,4):
                    modules.evaluate(" (el,n)=>el.style.paddingTop=(2+n)+'px' ",offset)
                    edges()
                    check_first_page(('extra padding',offset))
                    adjustments.append(view.evaluate("el=>parseFloat(el.style.getPropertyValue('--overview-inset-adjust')||0)"))
                assert min(adjustments)<0<max(adjustments), adjustments
                modules.evaluate("el=>el.style.removeProperty('padding-top')")
                edges()
                current.locator('.live-sub-toggle').click()
                expect(current.locator('.live-sub-row:visible')).to_have_count(1)
                expect(current.locator('.is-sub-animating')).to_have_count(0)
                edges()
                check_first_page('expanded')
            if count==5:
                page.evaluate("changeSettings({fontScale:'xl'})")
                edges()
                check_first_page((width,'xl'))
                short=panel.locator('.overview-merged-stack:visible')
                assert not short.locator('.steps-data-table:visible').evaluate("el=>el.classList.contains('is-virtualized')")
                expect(short.locator('tr.is-partial-first-page')).to_have_count(0)
                assert short.evaluate("""el=>[...el.querySelectorAll('.steps-data-table tbody tr')]
                  .every(row=>getComputedStyle(row).clipPath==='none')""")
                short.evaluate('el=>el.scrollTop=el.scrollHeight')
                edges()
                expect(short.locator('tr.is-partial-first-page')).to_have_count(0)
                short.evaluate('el=>el.scrollTop=0')
                page.evaluate("changeSettings({fontScale:'md'})")
                edges()
        # Keep one running session and a virtualized history while resizing.
        # Rows clip naturally at the bottom edge with no hidden first-page blank.
        assert panel.locator('.steps-data-table:visible').evaluate("el=>el.classList.contains('is-virtualized')")
        for zoom in (1.25,1.3,1):
            page.evaluate('z=>document.documentElement.style.zoom=z',zoom)
            for height in (928,694,677,860):
                page.set_viewport_size({'width':width,'height':height})
                edges()
                check_first_page((width,zoom,height))
                state=view.evaluate("""el=>{
                  const rows=el.querySelectorAll('.steps-data-table tbody tr:not(.step-vsizer,.step-vspacer)');
                  if(!rows.length || [...rows].some(row=>getComputedStyle(row).clipPath!=='none')) return null;
                  return [el.scrollHeight,el.clientHeight,el.style.getPropertyValue('--overview-inset-adjust')];
                }""")
                assert state is not None,(width,zoom,height)
                view.evaluate('el=>el.scrollTop=45')
                edges()
                assert view.evaluate("el=>el.style.getPropertyValue('--overview-inset-adjust')")==state[2]
                assert view.evaluate("""el=>el.scrollTop>0 &&
                    [...el.querySelectorAll('tbody tr')].every(row=>getComputedStyle(row).clipPath==='none')""")
                view.evaluate('el=>el.scrollTop=0')
                edges()
                assert view.evaluate("el=>[el.scrollHeight,el.clientHeight]")==state[:2]
                check_first_page(('back at top',width,zoom,height))
                expect(view.locator('tr.is-partial-first-page')).to_have_count(0)
            visible_rows=view.locator('.steps-data-table tbody tr:not(.step-vsizer,.step-vspacer)')
            first_text=visible_rows.first.inner_text()
            view.evaluate('el=>el.scrollTop=el.scrollHeight')
            edges()
            last=visible_rows.last
            assert last.inner_text()!=first_text
            assert last.evaluate("""row=>{
              const bounds=row.getBoundingClientRect(),view=row.closest('.overview-merged-stack').getBoundingClientRect();
              return bounds.top>=view.top && bounds.bottom<=view.bottom+1 && getComputedStyle(row).clipPath==='none';
            }"""), (width,zoom)
            view.evaluate('el=>el.scrollTop=0')
            edges()
            expect(visible_rows.first).to_have_text(first_text,use_inner_text=True)
        page.evaluate("document.documentElement.style.removeProperty('zoom')")
        page.evaluate("""async ()=>{
          const {acceptThread}=await import('/monitor/src/store/telemetryStore.js');
          window.showActivity=(model,count,approval=false,effort='high')=>{
            const id='parent', modelSelection={model,options:[{id:'reasoningEffort',value:effort}]};
            const thread={id,title:'检查长会话的上下文与用量统计以及主会话和子代理的明细对齐',modelSelection,status:'running',pendingApprovalCount:approval?1:0};
            const children=Array.from({length:count},(_,i)=>({cascadeId:'child'+i,agentId:'child'+i,index:i+1,
              agentKind:'subagent',isRunning:false,thread:{id:'child'+i},role:'核对明细'}));
            acceptThread({thread,children,environmentId:'test',directory:new Map(),projection:{thread,providerTurns:[]}});
          };
          showActivity('auto/gpt-6.3-astra-'+ 'extended-'.repeat(8)+'preview',6);
        }""")
        expect(activity.locator('.live-sub-toggle')).to_have_text('6')
        expect(activity.locator('.live-sub-toggle')).to_have_accessible_name('6 个子代理')
        check_activity_layout(activity,children=True,long_model=True)
        page.evaluate("showActivity('auto/gpt-6.3-astra',6)")
        expect(activity.locator('.live-activity-detail')).to_have_text('6.3-astra high')
        check_activity_layout(activity,children=True)
        shot('activity-'+str(width))
        before=activity.bounding_box()
        page.evaluate("showActivity('auto/gpt-6.3-astra',6,true)")
        approval=activity.locator('.live-activity-phase')
        expect(approval).to_be_visible()
        expect(approval).to_have_text('等待确认')
        assert activity.bounding_box()['height']==before['height']
        page.evaluate("showActivity('auto/gpt-6.3-astra',0)")
        expect(approval).to_be_hidden()
        expect(activity.locator('.live-sub-toggle')).to_be_hidden()
        check_activity_layout(activity,children=False)
        assert activity.bounding_box()['height']==before['height']
        page.evaluate("showActivity('auto/gpt-6.3-astra',6,false,'medium')")
        expect(activity.locator('.live-activity-detail')).to_have_text('6.3-astra medium')
        assert activity.locator('.live-model-name').evaluate('el=>el.scrollWidth<=el.clientWidth+1')
        for language,label in [('zh-CN','等待确认'),('en-US','Awaiting approval')]:
            page.evaluate("language=>changeSettings({language})",language)
            for model in (None,'o3'):
                page.evaluate("model=>showActivity(model,6,true,'')",model)
                expect(approval).to_have_text(label)
                detail=activity.locator('.live-activity-detail')
                if model:
                    expect(detail).to_have_text(model)
                else:
                    expect(detail).to_be_hidden()
                assert approval.evaluate('el=>el.clientWidth>0 && el.scrollWidth<=el.clientWidth+1'),(width,language,model)
        if width > 1000:
            assert approval.evaluate("""phase=>{
              const row=phase.closest('.live-task-main-row'),label=phase.textContent;
              row.classList.remove('is-awaiting');
              phase.textContent='Compaction finished, resuming reasoning';
              const a=phase.getBoundingClientRect(),b=phase.parentElement.getBoundingClientRect();
              phase.textContent=label;
              row.classList.add('is-awaiting');
              return a.width>0 && a.left>=b.left-0.5 && a.right<=b.right+0.5;
            }""")
        page.evaluate("changeSettings({language:'zh-CN'})")
    for scale,width in [('lg',500),('xl',330),('xl',390),('xl',560)]:
        page.set_viewport_size({"width":width,"height":860})
        page.evaluate("scale=>changeSettings({language:'en-US',fontScale:scale})",scale)
        page.evaluate("showActivity('auto/gpt-6.3-astra',12,true)")
        expect(approval).to_have_text('Awaiting approval')
        edges()
        assert activity.locator('.live-task-main-row').evaluate("""el=>{
          const title=el.querySelector('.live-task-title'),phase=el.querySelector('.live-activity-phase');
          return title.clientWidth>=4*parseFloat(getComputedStyle(title).fontSize) &&
            phase.clientWidth>=phase.scrollWidth-1 && el.scrollWidth<=el.clientWidth+1;
        }"""),(scale,width)
    page.evaluate("changeSettings({language:'zh-CN',uiTheme:'default',fontScale:'lg'})")
    page.set_viewport_size({"width":330,"height":860})
    page.evaluate("showActivity('auto/gpt-6.3-astra',1)")
    expect(panel).to_have_attribute('data-ui-theme','default')
    expect(panel.locator('.ctx-agent-pill.is-more-toggle')).to_have_count(0)
    expect(panel.locator('.ctx-agent-pill:visible')).to_have_count(3)
    page.evaluate("changeSettings({uiTheme:'liquid_glass',fontScale:'md'})")
    page.set_viewport_size({"width":1160,"height":860})
    page.evaluate('watchFamily()')
    page.wait_for_function('retryReady()')
    page.evaluate('splitSessions(true)')
    page.wait_for_function("stepCount('A')===2")
    page.evaluate('splitSessions(false)')
    page.wait_for_function('retryReady()')
    shot('family')
    expect(panel.locator('.session-follow-prefix')).to_have_text('本窗')
    expect(activity.locator('.live-sub-toggle')).to_have_attribute('aria-expanded','true')
    expect(activity.locator('.live-task-title')).to_have_text('测试主会话')
    expect(activity.locator('.live-activity-progress,.live-sub-steps,.badge-main')).to_have_count(0)
    expect(activity.locator('.live-sub-model')).to_be_hidden()
    assert '步' not in activity.inner_text()
    assert activity.evaluate("""el=>['.live-activity-elapsed','.live-sub-elapsed']
        .map(s=>el.querySelector(s).getBoundingClientRect().right)
        .every((x,i,xs)=>Math.abs(x-xs[0])<1)""")
    assert panel.locator('.ctx-inspector-bar').bounding_box()['y']>panel.locator('.ctx-segment-meter:visible').bounding_box()['y']
    check_agent_column()
    assert panel.bounding_box()['width']==single_width
    for selector in ['.panel-title .agent-badge','td .badge-main']:
        expect(panel.locator(selector+':visible').first).to_have_css('background-color','rgba(0, 0, 0, 0)')
    child_bg=panel.locator('.live-sub-left .agent-badge:visible').first.evaluate("el=>getComputedStyle(el).backgroundColor")
    assert child_bg!='rgba(0, 0, 0, 0)'
    expect(table.locator('.badge-sub-1').first).to_have_css('background-color',child_bg)
    expect(panel.locator('.live-sub-row:visible')).to_have_count(1)
    expect(panel.locator('.live-sub-role:visible')).to_have_text('核对明细')
    expect(panel.locator('.steps-data-table tbody .agent-badge:visible')).to_have_text(['子1','子1','主'])
    check_agent_run('子1')
    expect(panel.locator('[data-pill-key="B"]')).to_contain_text('30%')
    expect(panel.locator('[data-pill-key="main"]')).to_contain_text('70%')
    panel.locator('[data-pill-key="B"]').click()
    expect(panel.locator('[data-pill-key="B"]')).to_have_attribute('aria-pressed','true')
    ctx_badge=panel.locator('.panel-title .agent-badge:visible')
    expect(ctx_badge).to_contain_text('子代理 #1')
    expect(ctx_badge).to_have_css('background-color','rgba(0, 0, 0, 0)')
    panel.locator('[data-pill-key="main"]').click()
    expect(ctx_badge).to_have_text('主代理')
    page.wait_for_function('aggSpeed()===50')
    page.evaluate('expireChild()')
    page.wait_for_function('aggSpeed()===null')
    page.evaluate('renumber(false)')
    expect(panel.locator('.steps-data-table tbody .agent-badge:visible')).to_have_text(['子2','子2','主'])
    page.evaluate('renumber(true)')
    expect(panel.locator('.steps-data-table tbody .agent-badge:visible')).to_have_text(['子1','子1','主'])
    family_edges=edges()
    page.evaluate('advanceChild()')
    expect(activity.locator('.live-sub-elapsed')).to_be_visible()
    expect(panel.locator('.steps-data-table tbody .agent-badge:visible')).to_have_count(4)
    page.evaluate('stopChild()')
    expect(panel.locator('.live-sub-row:visible')).to_have_count(0)
    assert page.evaluate("hasSubscription('B')")
    expect(panel.locator('.steps-data-table tbody .agent-badge:visible')).to_have_count(4)
    page.evaluate('catchUp()')
    page.wait_for_function("!hasSubscription('B')")
    expect(panel.locator('.steps-data-table tbody .agent-badge:visible')).to_have_count(4)
    page.evaluate('restartChild()')
    page.wait_for_function("hasSubscription('B')")
    expect(activity.locator('.live-sub-elapsed:visible')).to_have_text('1s')
    page.evaluate('childApproval(1)')
    expect(activity.locator('.live-sub-summary')).to_have_text('等待确认')
    expect(activity.locator('.live-sub-row.is-awaiting')).to_be_visible()
    page.evaluate('childApproval(0)')
    expect(activity.locator('.live-sub-summary')).to_have_text('运行中')
    expect(activity.locator('.live-sub-row.is-awaiting')).to_have_count(0)
    page.evaluate('stopChild()')
    page.wait_for_function("!hasSubscription('B')")
    expect(panel.locator('.live-sub-row:visible')).to_have_count(0)
    assert edges()==family_edges
    expect(activity.locator('.live-sub-toggle')).to_have_attribute('aria-expanded','false')
    panel.locator('.live-sub-toggle:visible').click()
    expect(activity.locator('.live-sub-elapsed')).to_be_hidden()
    expect(activity.locator('.live-sub-summary')).to_have_text('已完成')
    def reverse_collapse(toggle):
        assert toggle.evaluate("""btn=>{
          btn.click();
          const collapsed=btn.getAttribute('aria-expanded')==='false';
          btn.click();
          return collapsed && btn.getAttribute('aria-expanded')==='true' && btn.classList.contains('is-expanded');
        }""")
    reverse_collapse(activity.locator('.live-sub-toggle'))
    expect(activity.locator('.live-sub-row')).to_be_visible()
    assert '步' not in activity.locator('.live-sub-row').get_attribute('title')
    panel.locator('.steps-inline-scope-select:visible .select-trigger').click()
    shot('family-options')
    expect(page.locator('.select-option-meta:visible')).to_have_text(['4步','1步','3步'])
    panel.locator('.steps-inline-scope-select:visible .select-trigger').click()
    panel.locator('.steps-data-table tbody .agent-badge:visible').first.click()
    expect(panel.locator('.steps-data-table tbody .agent-badge:visible')).to_have_count(3)
    check_agent_column()
    table.locator('button.agent-badge').first.click()
    expect(table.locator('button.agent-badge')).to_have_count(4)
    page.evaluate('openHistory()')
    page.wait_for_function('hasHistory()')
    page.evaluate("pick('C')")
    expect(activity.locator('button.live-task-title')).to_be_visible()
    expect(activity.locator('.panel-title')).to_be_hidden()
    expect(panel.locator('.steps-data-table tbody .agent-badge:visible')).to_have_text(['主','子1','子1'])
    assert not page.evaluate("hasSubscription('D')")
    page.evaluate("pick('D')")
    page.wait_for_function("stepCount('D')===2")
    page.evaluate("pick('C');pick('D');pick('')")
    expect(panel.locator('.steps-data-table tbody .agent-badge:visible')).to_have_text(['子1','子1','子1','主'])
    page.wait_for_function("!hasSubscription('D')")
    assert page.evaluate('closeFamily()')==0
    page.evaluate('longFamily()')
    expect(table).to_have_class(re.compile(r'.*is-cols-locked.*'))
    check_agent_column()
    expect(table.locator('.step-vsizer [data-col=agent]')).to_have_text('子10')
    expect(table.locator('.step-vsizer button')).to_have_count(0)
    more=panel.locator('.ctx-agent-pill.is-more-toggle')
    def check_collapsed():
        expect(more).to_have_text(re.compile(r'^\+\d+$'))
        expect(more).to_have_attribute('aria-expanded','false')
        hidden=11-panel.locator('.ctx-agent-pill:not(.is-more-toggle):not([data-pill-key="auto"])').count()
        expect(more).to_have_text(f'+{hidden}')
        expect(more).to_have_accessible_name(f'展开其余 {hidden} 个代理的上下文窗口')
        assert more.evaluate("""button=>{
          const group=button.parentElement;
          const box=group.getBoundingClientRect();
          return group.scrollWidth<=group.clientWidth+1 &&
            Math.abs(box.right-button.getBoundingClientRect().right)<1 &&
            [...group.children].every(el=>Math.abs(el.getBoundingClientRect().top-box.top)<1);
        }""")
    check_collapsed()
    more.click()
    expect(more).to_have_attribute('aria-expanded','true')
    panel.locator('[data-pill-key="sub9"]').click()
    expect(ctx_badge).to_contain_text('子代理 #10')
    reverse_collapse(more)
    expect(panel.locator('.ctx-agent-pill:not(.is-more-toggle)')).to_have_count(12)
    more.click()
    check_collapsed()
    expect(panel.locator('[data-pill-key="sub9"]')).to_be_visible()
    page.set_viewport_size({"width":390,"height":860})
    edges()
    check_collapsed()
    expect(panel.locator('[data-pill-key="sub9"]')).to_have_attribute('aria-pressed','true')
    page.set_viewport_size({"width":1160,"height":860})
    edges()
    check_collapsed()
    scope=panel.locator('.steps-inline-scope-select:visible .select-trigger')
    scope.click()
    options=page.locator('.select-option:visible')
    options.nth(2).click()
    options.nth(3).click()
    scope.click()
    expect(badges).to_have_text(['子1','子1','子2','子2'])
    expect(panel.locator('.steps-inline-scope-select')).to_have_class(re.compile(r'\bis-filtered\b'))
    check_agent_run('子1')
    badges.first.click(modifiers=['Control'])
    expect(badges).to_have_text(['子2','子2'])
    check_agent_run('子2')
    badges.first.press('Enter')
    expect(table.locator('.step-vsizer [data-col=agent]')).to_have_text('子10')
    scroll_to="(el,bottom)=>{const sc=el.closest('.custom-scroll-content');sc.scrollTop=bottom?sc.scrollHeight:0}"
    table.evaluate(scroll_to,True)
    # The virtual window starts partway through a long run of the same agent.
    expect(badges.first).to_have_text('子10')
    expect(badges.first).to_have_css('font-weight','500')
    expect(table.locator('tr.is-agent-start')).to_have_count(0)
    check_agent_column()
    shot('family-bottom')
    table.evaluate(scroll_to,False)
    table.locator('th[data-col=time]').click()
    expect(table.locator('th[data-col=time]')).to_have_attribute('aria-sort','descending')
    check_agent_column()
    table.locator('th[data-col=time]').click()
    expect(table.locator('th[data-col=time]')).to_have_attribute('aria-sort','ascending')
    check_agent_run('子10')
    table.locator('th[data-col=time]').click()
    expect(table.locator('th[data-col=time]')).to_have_attribute('aria-sort','none')
    page.evaluate("changeSettings({language:'en-US'})")
    check_agent_column('Agent')
    page.evaluate("changeSettings({uiTheme:'default',fontScale:'lg'})")
    expect(panel).to_have_attribute('data-ui-theme','default')
    expect(table.locator('button.badge-main').first).not_to_have_css('background-color','rgba(0, 0, 0, 0)')
    check_agent_column('Agent')
    page.evaluate("changeSettings({uiTheme:'liquid_glass',fontScale:'md'})")
    expect(panel).to_have_attribute('data-ui-theme','liquid-glass')
    page.evaluate("""document.documentElement.dataset.theme='dark';
      document.body.style.background='#191b20';document.querySelector('form').style.background='#27292c'""")
    expect(panel).to_have_attribute('data-color-scheme','dark')
    page.set_viewport_size({"width":390,"height":740})
    table.evaluate("el=>el.scrollIntoView({block:'start'})")
    shot('family-narrow')
    check_summary_layout(2)
    expect(panel.locator('.steps-view-mode-btn').first).to_have_accessible_name('List')
    assert panel.locator('.steps-header-controls .panel-title').evaluate('el=>el.scrollWidth<=el.clientWidth+1')
    check_agent_column('Agent')
    assert 0<=edges()[0] and edges()[1]<=390
    assert table.evaluate("""el=>{
      const pane=el.parentElement;
      pane.scrollLeft=pane.scrollWidth;
      const cost=el.querySelector('th[data-col=cost]').getBoundingClientRect();
      const box=pane.getBoundingClientRect();
      pane.scrollLeft=0;
      return cost.right<=box.right+1 && cost.left>=box.left;
    }""")
    page.evaluate("""delete document.documentElement.dataset.theme;
      document.body.style.background='';document.querySelector('form').style.background=''""")
    page.evaluate("changeSettings({language:'zh-CN'})")
    page.set_viewport_size({"width":1160,"height":860})
    page.evaluate("switchThread('B');showSummary()")
    check_fixed_metrics()
    expect(panel.locator('.steps-inline-scope-select:visible')).to_have_count(0)
    # The table may grow on both sides, but the running label and composer controls
    # must not drag the open panel along when their widths change.
    initial=edges()
    assert abs(center(initial)-capsule_center())<1
    page.set_viewport_size({"width":1560,"height":860})
    anchored=edges()
    assert anchored[1]==initial[1]+200
    baseline=capsule_center()
    assert abs(center(anchored)-baseline)<1
    for count,subs in [(1,1),(1,0),(10,0),(0,0)]:
        page.evaluate('args=>showSummary(...args)',[count,subs])
        assert edges()==anchored
        expect(panel.locator('button.live-task-title:visible')).to_have_count(count)
        if subs or count==10:
            assert capsule_center()>baseline
    for selector,width in [('[data-model]','510px'),('[data-attach]','105px')]:
        button=page.locator(selector)
        button.evaluate('(el,w)=>el.style.width=w',width)
        assert edges()==anchored and capsule_center()!=baseline
        button.evaluate("el=>el.style.width=''")
        assert edges()==anchored
    page.evaluate("showSummary(0,0,'extremely-long-provider-and-model-name-with-full-reasoning')")
    expanded=edges()
    assert expanded[0]<anchored[0] and expanded[1]>anchored[1] and expanded[2]==anchored[2]
    assert abs(center(expanded)-baseline)<1
    page.evaluate("showSummary(1,1,'extremely-long-provider-and-model-name-with-full-reasoning')")
    assert edges()==expanded
    page.evaluate('showSummary()')
    assert edges()==anchored
    # Reopening uses the current capsule. Its width may shrink again before
    # the main panel closes, including when the last subagent finishes.
    page.evaluate('showSummary(1,1)')
    cap.click()
    panel.wait_for(state='hidden')
    cap.click()
    panel.wait_for()
    reopened=edges()
    assert abs(center(reopened)-capsule_center())<1 and center(reopened)>center(anchored)
    page.evaluate('showSummary()')
    assert edges()==reopened
    page.set_viewport_size({"width":1160,"height":860})
    assert edges()==initial
    # Measure inside the same frame, before a resize observer can correct a jump.
    assert panel.evaluate("""el=>{
      const old=el.style.maxHeight, before=el.getBoundingClientRect();
      el.style.maxHeight='240px';
      const after=el.getBoundingClientRect();
      el.style.maxHeight=old;
      return after.height<before.height && after.bottom===before.bottom;
    }""")
    panel.locator('.ctx-legend-toggle').click()
    legend=panel.locator('.ctx-legend-grid:visible')
    for host,local in [(10000,10000),(11000,10000),(11000,11000),(10000,11000)]:
        page.evaluate('([a,b])=>showBreakdown(a,b)',[host,local])
        expected=9+int(host>local)
        expect(legend.locator('.legend-item:visible')).to_have_count(expected)
        expect(panel.locator('.ctx-summary-pct:visible')).to_have_text(f'{(host+250)/500}%')
        labels=legend.inner_text()
        assert all(label in labels for label in ('工具结果','对话历史','系统提示词','用户规则','模型回复','用户消息')), labels
        assert '缓存输入' not in labels and '新增输入' not in labels
        assert ('待同步' in labels)==(host>local)
        assert panel.locator('.ctx-segment-meter:visible .progress-seg.is-active').count()==expected
        if host>local:
            shot('context-sync')
    for source,percent,labels in [
        ('codex','35%',('工具结果','用户消息','模型回复')),
        ('agy','21%',('工具结果','用户消息','未分类','模型回复')),
    ]:
        page.evaluate('showHistory',source)
        expect(panel.locator('.ctx-summary-pct:visible')).to_have_text(percent)
        expect(legend.locator('.legend-item:visible')).to_have_count(len(labels))
        assert all(key in legend.inner_text() for key in labels)
        assert panel.locator('.ctx-segment-meter:visible .progress-seg.is-active').count()==len(labels)
    panel.locator('.ctx-legend-toggle').click()
    page.evaluate("switchThread('A')")
    page.get_by_text('曲线',exact=True).first.click()
    page.get_by_text('点阵',exact=True).first.click()
    page.get_by_text('列表',exact=True).first.click()
    # A full Live panel, Usage and Settings share the same vertical bounds.
    page.evaluate('longFamily()')
    expect(table.locator('.step-vsizer [data-col=agent]')).to_have_text('子10')
    def panel_bounds():
        box=panel.bounding_box()
        return box['y'],box['height']
    live_bounds=panel_bounds()
    usage_tab=page.get_by_text("用量统计",exact=True).first
    usage_tab.click()
    page.evaluate('pendingUsage()')
    loading=panel.get_by_text('正在读取用量…',exact=True)
    expect(loading).to_be_visible()
    cost=panel.locator('.cons-hero-cost')
    expect(cost).to_be_hidden()
    expect(panel.locator('.cons-export-menu')).to_be_hidden()
    cold=panel.bounding_box()
    filters=panel.locator('.cons-overview-controls .segmented')
    filter_box=filters.bounding_box()
    page.evaluate('showUsage()')
    shot("usage")
    assert panel_bounds()==live_bounds
    assert '当前环境' not in panel.locator('.cons-badge:visible').first.inner_text()
    assert panel.bounding_box()==cold and filters.bounding_box()==filter_box
    assert '$0.42' in panel.inner_text()
    peak=panel.locator('.trend-peak-pill:visible')
    expect(peak).to_contain_text('18:00')
    # The host can report pending a frame after the tab became visible.
    for origin,updated in [('实时监控',0.43),('偏好设置',0.44)]:
        previous=cost.inner_text()
        page.get_by_text(origin,exact=True).first.click()
        usage_tab.click()
        expect(panel.locator('.cons-view-stage .view-pane')).to_have_css('animation-name','none')
        page.evaluate('pendingUsage()')
        assert edges()==[cold['x'],cold['x']+cold['width'],cold['y']+cold['height']]
        assert panel.bounding_box()==cold and cost.is_visible() and cost.inner_text()==previous
        assert peak.is_visible() and not loading.is_visible()
        page.evaluate('value=>showUsage(value)',updated)
        expect(cost).to_have_text(f'${updated}')
        assert panel.bounding_box()==cold
    def verify_new_year(labels,width):
        page.set_viewport_size({'width':width,'height':860})
        page.evaluate('window.usageClock=+new Date(2027,0,1,18,37);showUsage()')
        badge=panel.locator('.cons-badge:visible').first
        positions=[]
        for label in labels:
            filters.get_by_text(label,exact=True).click()
            expect(badge).to_be_visible()
            expect(badge).to_have_attribute('title',re.compile('2027-01-01 18:37'))
            if label==labels[1]:
                expect(badge).to_have_attribute('title',re.compile('2026-12-31 18:37'))
                assert '2026' not in badge.inner_text()
                shot('usage-new-year-'+labels[0]+'-'+str(width))
            positions.append(panel.evaluate('''el=>{
              const box=s=>el.querySelector(s).getBoundingClientRect();
              const h=box('.cons-overview-head'),c=box('.cons-overview-controls'),d=box('.cons-badge');
              if(d.right>c.left+1 && d.bottom>c.top+1 || c.right>h.right+1) throw Error('header overlap');
              const trend=el.querySelector('.trend-line').closest('.panel').getBoundingClientRect();
              return [c.top-h.top,box('.cons-hero-cost').top-h.top,trend.top-h.top];
            }'''))
        for p in positions[1:]:
            assert all(abs(x-y)<1 for x,y in zip(p,positions[0])),positions
        head=panel.locator('.cons-overview-head')
        before=head.bounding_box()['height']
        page.evaluate('emptyUsage()')
        expect(panel.locator('.cons-export-menu')).to_be_hidden()
        assert head.bounding_box()['height']==before
        for state in ['blockedUsage()', 'failUsage()']:
            page.evaluate(state)
            expect(head.locator('[role=status]')).to_be_visible()
            assert head.evaluate('''el=>{
              const msg=el.querySelector('[role=status]').getBoundingClientRect();
              const controls=el.querySelector('.cons-overview-controls').getBoundingClientRect();
              return msg.right<=controls.left+1 || msg.bottom<=controls.top+1;
            }''')
        page.set_viewport_size({'width':1160,'height':860})
        page.evaluate('window.usageClock=+new Date(2026,11,30,18,37,21,234);showUsage()')
        filters.get_by_text(labels[0],exact=True).click()
    verify_new_year(['今天','24小时','7天','14天','30天'],1160)
    verify_new_year(['今天','24小时','7天'],500)
    verify_new_year(['今天','24小时','7天'],390)
    page.get_by_text('24小时',exact=True).first.click()
    expect(peak).to_contain_text('11:37')
    expect(peak).to_contain_text('11.0k')
    shot("usage-24h")
    assert panel.locator('.trend-line:visible').first.evaluate('el=>el.getBBox().height')>0
    page.evaluate("""showUsage(0,{provider:'codex',model:'auto/gpt-6.3-astra',costSource:'unpriced',
      unpricedRecords:4,totals:{uncachedInputTokens:40000,cachedInputTokens:560000,outputTokens:4000}})""")
    expect(cost).to_have_text('$0.70')
    expect(panel.locator('.cons-model-tr td').nth(3)).to_have_text('$0.70')
    model_name=panel.locator('.cons-model-tr td').first
    expect(model_name).to_have_text('gpt-6.3-astra')
    assert 'auto/gpt-6.3-astra' in model_name.get_attribute('title')
    expect(peak).to_contain_text('604')
    page.evaluate("""showUsage(1,{provider:'codex',model:'auto/gpt-6.3-astra'},
      [{provider:'claudeAgent',model:'codex/gpt-6.3-astra',costUsd:0.25}])""")
    expect(panel.locator('.cons-model-tr')).to_have_count(1)
    expect(model_name).to_have_text('gpt-6.3-astra')
    expect(cost).to_have_text('$1.25')
    title=model_name.get_attribute('title')
    assert 'auto/gpt-6.3-astra' in title and 'codex/gpt-6.3-astra' in title
    assert '$1.00' in title and '$0.25' in title and '4 次' in title
    page.get_by_text('7天',exact=True).first.click()
    expect(peak).to_contain_text('12/30')
    page.get_by_text('自定义',exact=True).first.click()
    assert page.evaluate('rangeDuration()')==86400000
    page.evaluate('showUsage();blockedUsage()')
    expect(panel.get_by_text('部分数据需在 T3 Usage 中授权',exact=True)).to_be_visible()
    expect(cost).to_be_hidden()
    expect(panel.locator('.cons-export-menu')).to_be_hidden()
    page.evaluate('pendingUsage()')
    expect(cost).to_be_hidden()
    expect(panel.locator('.cons-export-menu')).to_be_hidden()
    page.evaluate('failUsage()')
    expect(panel.get_by_text("读取失败，请刷新重试",exact=True)).to_be_visible()
    page.get_by_text('7天',exact=True).first.click()
    expect(peak).to_contain_text('12/30')
    page.get_by_text("偏好设置",exact=True).first.click()
    shot("settings")
    assert panel_bounds()==live_bounds
    assert panel.locator('.settings-tab-stack').evaluate('el=>el.scrollHeight<=el.clientHeight+1')
    row=panel.locator('.settings-maintenance')
    logo=row.locator('.settings-version-badge img.settings-version-logo')
    expect(logo).to_be_visible()
    logo.evaluate('img=>img.decode()')
    assert logo.evaluate("img=>img.currentSrc.endsWith('/src/icons/t3-monitor-icon.png') && img.naturalWidth>0")
    check=row.locator('.settings-update')
    actions=row.locator('.settings-compact-actions')
    reset=actions.locator('button').last
    expect(check.locator('svg[data-icon-name="download"]')).to_be_visible()
    expect(reset.locator('svg[data-icon-name="rotate-ccw"]')).to_be_visible()
    def check_toolbar():
        assert actions.evaluate("""el=>{
          const [update,reset]=el.children;
          const left=update.getBoundingClientRect(),right=reset.getBoundingClientRect();
          return Math.abs(left.top-right.top)<1 && left.right<right.left &&
            el.scrollWidth<=el.clientWidth+1 && getComputedStyle(el,'::before').flexBasis==='1px' &&
            getComputedStyle(el).backgroundColor!=='rgba(0, 0, 0, 0)';
        }""")
        assert row.evaluate('el=>el.scrollWidth<=el.clientWidth+1'),row.evaluate('el=>[el.innerText,el.scrollWidth,el.clientWidth]')
    check_toolbar()
    check.focus()
    check.press('Tab')
    expect(reset).to_be_focused()
    expect(reset).to_have_css('outline-style','solid')
    reset.press('Shift+Tab')
    expect(check).to_be_focused()
    expect(check).to_have_css('outline-style','solid')
    check.hover()
    expect(check).not_to_have_css('box-shadow','none')
    expect(reset).to_have_css('box-shadow','none')
    reset.click()
    expect(reset).to_have_text('确认重置')
    expect(reset).to_have_class(re.compile('btn-danger-confirm'))
    assert not updates
    assert row.evaluate('el=>Math.abs(el.firstElementChild.offsetTop-el.lastElementChild.offsetTop)<12')
    check.click()
    expect(panel.get_by_text('当前已是最新版本 (v'+initial_version+')',exact=True)).to_be_visible()
    expect(reset).to_have_text('恢复默认')
    expect(reset).not_to_have_class(re.compile('btn-danger-confirm'))
    check.click()
    expect(panel.get_by_text('有本地改动，未更新',exact=True)).to_be_visible()
    expect(check).to_be_enabled()
    expect(reset).to_be_enabled()
    expect(check).not_to_have_class(re.compile('is-updating'))
    assert updates==['check','check','install-'+'a'*64]
    page.get_by_text('简洁 (如 6.3-astra high)',exact=True).first.click()
    page.get_by_text('原始 ID (如 gpt-6.3-astra high)',exact=True).last.click()
    page.wait_for_timeout(350)
    page.get_by_text('实时监控',exact=True).first.click()
    page.evaluate('showSummary()')
    expect(panel.locator('.step-model-name:visible').first).to_have_text('auto/gpt-6.3-astra high')
    usage_tab.click()
    page.evaluate("showUsage(1,{model:'gemini-4-helium-xhigh'})")
    expect(model_name).to_have_text('gemini-helium')
    page.get_by_text('偏好设置',exact=True).first.click()
    assert '显示方式' not in panel.inner_text()
    assert all(label not in panel.inner_text() for label in ['概览指标','底栏指标','明细列'])
    expect(panel.locator('.settings-tab-stack > .panel')).to_have_count(2)
    expect(panel.locator('.settings-tab-stack details, .tm-choices')).to_have_count(0)
    page.get_by_text('English',exact=True).first.click()
    page.wait_for_timeout(300)
    assert 'Chat composer' not in panel.inner_text() and 'Settings' in panel.inner_text()
    expect(check).to_have_text('Update')
    page.set_viewport_size({'width':390,'height':740})
    row.scroll_into_view_if_needed()
    expect(logo).to_be_visible()
    assert row.evaluate('el=>el.scrollWidth<=el.clientWidth+1')
    assert row.evaluate('el=>Math.abs(el.firstElementChild.offsetTop-el.lastElementChild.offsetTop)<12')
    shot('settings-en-narrow')
    check_toolbar()
    page.evaluate("changeSettings({fontScale:'xl'})")
    edges()
    check_toolbar()
    page.set_viewport_size({'width':330,'height':740})
    edges()
    reset.click()
    expect(reset).to_have_text('Confirm Reset')
    check_toolbar()
    narrow_update_probe=True
    check.click()
    expect(check).to_have_text('Update')
    expect(reset).to_be_enabled()
    narrow_update_probe=False
    check_toolbar()
    page.evaluate("changeSettings({fontScale:'md'})")
    page.set_viewport_size({'width':1160,'height':860})
    assert 'Raw ID (e.g. gpt-6.3-astra high)' in panel.inner_text()
    assert all(label not in panel.inner_text() for label in ['Overview metrics','Footer metrics','Detail columns'])
    saved=page.evaluate("JSON.parse(localStorage.getItem('t3-monitor.preferences.v1'))")
    assert saved['language']=='en-US'
    page.get_by_text('Usage',exact=True).first.click()
    verify_new_year(['Today','24h','7d','30d'],1160)
    verify_new_year(['Today','24h','7d'],500)
    verify_new_year(['Today','24h','7d'],390)
    assert not {'overviewMetrics','topbarCapsuleSlots','stepTableColumns'}.intersection(saved)
    page.get_by_text('Live',exact=True).first.click()
    expect(summary_labels).to_have_text(['Speed','TTFT','Cache','Cost'])
    check_fixed_metrics()
    page.get_by_text('Settings',exact=True).first.click()
    page.get_by_text('简体中文',exact=True).first.click()
    page.get_by_text("实时监控",exact=True).first.click()
    page.evaluate("switchThread('B',35000)")
    page.set_viewport_size({"width":390,"height":740})
    shot("narrow")
    check_summary_layout(2)
    expect(summary_labels).to_have_text(['速度','首字','缓存','费用'])
    assert '70%' in panel.inner_text()
    box=panel.bounding_box()
    assert box['x'] >= 0 and box['x'] + box['width'] <= 390
    assert box['y'] + box['height'] <= cap.bounding_box()['y']
    page.get_by_text("偏好设置",exact=True).first.click()
    page.evaluate("window.draft=document.querySelector('textarea'); draft.value='unsent'")
    # Reject incompatible React bindings before activation, and ignore an
    # otherwise compatible module which finishes importing after navigation.
    upgrade_probe='incompatible'
    check.click()
    expect(panel.get_by_text('已更新，请重新加载前端',exact=True)).to_be_visible()
    upgrade_probe='delayed'
    check.click()
    page.wait_for_function('!!window.finishImport')
    page.evaluate("switchThread('C'); window.finishImport()")
    page.evaluate("async ()=>{await import('/monitor-delayed/src/host.js'); await new Promise(requestAnimationFrame)}")
    expect(check).to_be_enabled()
    assert not page.evaluate('window.probeActivated')
    upgrade_probe=None
    for version in ['2.3.5','2.3.7']:
        check.click()
        expect(row.locator('.settings-version-badge')).to_contain_text('v'+version)
        expect(panel.get_by_text('已更新至 v'+version,exact=True)).to_be_visible()
        expect(panel).to_be_visible()
        expect(cap).to_have_count(1)
        assert page.evaluate("draft===document.querySelector('textarea') && draft.value==='unsent'")
    assert updates[3:]==['check','install-'+'b'*64,'check','install-'+'c'*64]
    page.keyboard.press("Escape")
    panel.wait_for(state='hidden')
    assert page.evaluate("hostEscapes")==0
    page.evaluate("removeMonitor()")
    page.keyboard.press("Escape")
    assert page.evaluate("hostEscapes")==1
    assert page.locator(".wm-capsule-host,.wm-portal-host").count()==0
    assert not errors
    browser.close()
