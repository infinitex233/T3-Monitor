"""Run after npm run build. All requests are intercepted in a fresh Chromium context."""
from pathlib import Path
from urllib.parse import urlsplit
from playwright.sync_api import sync_playwright, expect
import mimetypes

dist = Path(__file__).resolve().parents[1] / "dist"
(dist.parent / ".work").mkdir(exist_ok=True)
html = """<!doctype html><html lang="zh-CN"><meta charset="utf-8">
<style>body{background:#ededed;font:14px system-ui}form{position:fixed;bottom:12px;left:50%;transform:translateX(-50%);width:min(820px,96%);background:white;border-radius:16px}textarea{margin:6px;border:none;resize:none}.footer{display:flex;align-items:center;padding:8px}.right{display:flex;flex:1;justify-content:flex-end;align-items:center;gap:8px}</style>
<form><div data-chat-composer-surface><textarea placeholder="输入消息"></textarea><div class="footer" data-chat-composer-footer="true"><button data-attach>[attach]</button><div data-t3-monitor-slot></div><div class="right"><div data-chat-composer-footer-controls="true"><button data-model>Test model</button></div></div></div></div></form>
<script type=module>
import {attach,watchThreads} from '/monitor/src/host.js';
import {acceptThread,acceptUsage,selectConversation,telemetryStore} from '/monitor/src/store/telemetryStore.js';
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
window.watchFamily=()=>{
  const callbacks=new Map();
  const turn=(id,usedTokens)=>({id,model:'auto/gpt-6.3-astra',status:'completed',startedAt:now-usedTokens,
    tokenUsage:{usedTokens,maxTokens:10000},turnTokenUsage:{usageStatus:'complete',inputTokens:1000,cachedInputTokens:500,outputTokens:100}});
  const child={id:'B',title:'核对明细',status:'running',lineage:{parentThreadId:'A',relationshipToParent:'subagent'}};
  const main={id:'A',title:'测试主会话',status:'running'};
  const agent={id:'task',threadId:'A',childThreadId:'B',title:child.title,status:'running',startedAt:now-5000};
  const state={list:[main,child],A:{projection:{thread:main,providerTurns:[turn('a',7000)],subagents:[agent]}},
    B:{projection:{thread:child,providerTurns:[turn('b',5000),turn('c',3000)]}}};
  const registry={get:key=>state[key],subscribe:(key,fn)=>{callbacks.set(key,fn);return ()=>callbacks.delete(key)}};
  const originalFetch=window.fetch, originalInterval=window.setInterval, realNow=Date.now;
  let captured, cold=[state.B.projection.providerTurns[0]];
  const sample={source:'codex',modelKey:'gpt-6.3-astra',createdAtMs:Date.now()-3000,
    inputTokens:500,cacheReadTokens:500,outputTokens:100,measurementVersion:MEASUREMENT_VERSION,
    isComplete:true,speedSampleEligible:true,totalDurationSec:3,nativeTtftSec:1,totalTokPerSec:50};
  window.fetch=async url=>{
    if (url.pathname.endsWith('/index.json')) return Response.json({
      B:{child:true,stepCount:cold.length,revision:'child'+cold.length},
      D:{child:true,stepCount:2,revision:'history'}});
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
    child.status='running';child.activityRunStartedAt=realNow();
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
window.showSummary=(count=0,subs=0,modelKey='auto/gpt-6.3-astra')=>{
  const directory=new Map(Array.from({length:count},(_,i)=>['bg'+i,
    {cascadeId:'bg'+i,isRunning:true,runningSubagentCount:i===0?subs:0}]));
  const row=(offset,cache,out,ttft,seconds)=>({
    source:'codex',modelKey,effort:'high',createdAtMs:now-offset,
    inputTokens: 10000 - cache, cacheReadTokens:cache,outputTokens:out,
    measurementVersion:MEASUREMENT_VERSION,isComplete:true,speedSampleEligible:true,
    totalDurationSec:ttft+seconds,nativeTtftSec:ttft,totalTokPerSec:out/seconds
  });
  acceptThread({directory,thread:{id:'A'},environmentId:'test',context:{usedTokens:10600,maxTokens:50000},
    requests:{t:[row(20000,6000,200,2,5),row(10000,9000,600,4,3)]},
    projection:{thread:{id:'A'},providerTurns:[{id:'t',status:'completed',startedAt:now-20000}]}});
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
const requestUsage=()=>usageRequest(telemetryStore.getState(),+new Date(2026,11,30,18,37,21,234));
window.pendingUsage=()=>acceptUsage('test',requestUsage(),{isPending:true});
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

def intercept(route):
    url = urlsplit(route.request.url)
    if url.hostname != "localhost":
        return route.abort()
    if url.path == "/":
        return route.fulfill(body=html,content_type="text/html")
    if url.path.startswith('/monitor/local/'):
        if url.path.endswith('/index.json'):
            return route.fulfill(json={'D':{'child':True,'stepCount':2,'revision':'history'}})
        return route.fulfill(json={'$turns':[{'id':'v1','status':'completed','startedAt':10},
                                             {'id':'v2','status':'completed','startedAt':20}]})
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
    check_fixed_metrics()
    assert '25%' in panel.inner_text() and '81%' in panel.inner_text()
    assert 'Test model' in panel.inner_text()
    summary=panel.locator('.session-summary-panel')
    summary_labels=summary.locator('.cell-label')
    expect(summary_labels).to_have_text(['速度','首字','缓存','费用'])
    page.evaluate('showSummary()')
    values=summary.locator('.cell-num')
    expect(values.nth(0)).to_have_text('120')
    expect(values.nth(1)).to_have_text('3.0')
    expect(values.nth(2)).to_have_text('75%')
    expect(values.nth(3)).to_have_text('$0.078')
    expect(panel.locator('.step-model-name:visible').first).to_have_text('6.3-astra high')
    shot('session-summary')
    page.evaluate('watchFamily()')
    shot('family')
    expect(panel.locator('.live-sub-row:visible')).to_have_count(1)
    expect(panel.locator('.live-sub-row:visible')).to_contain_text('2步')
    expect(panel.locator('.steps-data-table tbody .agent-badge:visible')).to_have_text(['子1','子1','主'])
    expect(panel.locator('[data-pill-key="B"]')).to_contain_text('30%')
    expect(panel.locator('[data-pill-key="main"]')).to_contain_text('70%')
    page.wait_for_function('aggSpeed()===50')
    page.evaluate('expireChild()')
    page.wait_for_function('aggSpeed()===null')
    page.evaluate('renumber(false)')
    expect(panel.locator('.steps-data-table tbody .agent-badge:visible')).to_have_text(['子2','子2','主'])
    page.evaluate('renumber(true)')
    expect(panel.locator('.steps-data-table tbody .agent-badge:visible')).to_have_text(['子1','子1','主'])
    family_edges=edges()
    page.evaluate('advanceChild()')
    expect(panel.locator('.live-sub-row:visible')).to_contain_text('3步')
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
    expect(panel.locator('.live-sub-row:visible')).to_contain_text('3步')
    page.evaluate('stopChild()')
    page.wait_for_function("!hasSubscription('B')")
    expect(panel.locator('.live-sub-row:visible')).to_have_count(0)
    assert edges()==family_edges
    panel.locator('.live-sub-toggle:visible').click()
    expect(panel.locator('.live-sub-elapsed:visible')).to_have_text('3步')
    panel.locator('.steps-inline-scope-select:visible .select-trigger').click()
    shot('family-options')
    expect(page.locator('.select-option-meta:visible')).to_have_text(['4步','1步','3步'])
    panel.locator('.steps-inline-scope-select:visible .select-trigger').click()
    panel.locator('.steps-data-table tbody .agent-badge:visible').first.click()
    expect(panel.locator('.steps-data-table tbody .agent-badge:visible')).to_have_count(3)
    page.evaluate('openHistory()')
    page.wait_for_function('hasHistory()')
    page.evaluate("pick('C')")
    expect(panel.locator('.steps-data-table tbody .agent-badge:visible')).to_have_text(['主','子1','子1'])
    assert not page.evaluate("hasSubscription('D')")
    page.evaluate("pick('D')")
    page.wait_for_function("stepCount('D')===2")
    page.evaluate("pick('C');pick('D');pick('')")
    expect(panel.locator('.steps-data-table tbody .agent-badge:visible')).to_have_text(['子1','子1','子1','主'])
    page.wait_for_function("!hasSubscription('D')")
    assert page.evaluate('closeFamily()')==0
    page.evaluate("switchThread('B');showSummary()")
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
    panel.locator('.ctx-legend-toggle').click()
    page.evaluate("switchThread('A')")
    page.get_by_text('曲线',exact=True).first.click()
    page.get_by_text('点阵',exact=True).first.click()
    page.get_by_text('列表',exact=True).first.click()
    usage_tab=page.get_by_text("用量统计",exact=True).first
    usage_tab.click()
    page.evaluate('pendingUsage()')
    loading=panel.get_by_text('正在读取 T3 用量…',exact=True)
    expect(loading).to_be_visible()
    cost=panel.locator('.cons-hero-cost')
    expect(cost).to_be_hidden()
    expect(panel.locator('.cons-export-menu')).to_be_hidden()
    cold=panel.bounding_box()
    filters=panel.locator('.cons-overview-controls .segmented')
    filter_box=filters.bounding_box()
    page.evaluate('showUsage()')
    shot("usage")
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
    assert 'Raw ID (e.g. gpt-6.3-astra high)' in panel.inner_text()
    assert all(label not in panel.inner_text() for label in ['Overview metrics','Footer metrics','Detail columns'])
    saved=page.evaluate("JSON.parse(localStorage.getItem('t3-monitor.preferences.v1'))")
    assert saved['language']=='en-US'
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
    expect(summary_labels).to_have_text(['速度','首字','缓存','费用'])
    assert '70%' in panel.inner_text()
    box=panel.bounding_box()
    assert box['x'] >= 0 and box['x'] + box['width'] <= 390
    assert box['y'] + box['height'] <= cap.bounding_box()['y']
    page.keyboard.press("Escape")
    panel.wait_for(state='hidden')
    assert page.evaluate("hostEscapes")==0
    page.evaluate("removeMonitor()")
    page.keyboard.press("Escape")
    assert page.evaluate("hostEscapes")==1
    assert page.locator(".wm-capsule-host,.wm-portal-host").count()==0
    assert not errors
    browser.close()
