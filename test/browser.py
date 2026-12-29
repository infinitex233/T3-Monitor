"""Run after npm run build. All requests are intercepted in a fresh Chromium context."""
from pathlib import Path
from urllib.parse import urlsplit
from playwright.sync_api import sync_playwright
import mimetypes

dist = Path(__file__).resolve().parents[1] / "dist"
(dist.parent / ".work").mkdir(exist_ok=True)
html = """<!doctype html><html lang="zh-CN"><meta charset="utf-8">
<style>body{background:#ededed;font:14px system-ui}form{position:fixed;bottom:12px;left:50%;transform:translateX(-50%);width:min(820px,96%);background:white;border-radius:16px}textarea{margin:6px;border:none;resize:none}.footer{display:flex;align-items:center;padding:8px}.right{display:flex;flex:1;justify-content:flex-end;align-items:center;gap:8px}</style>
<form><div data-chat-composer-surface><textarea placeholder="输入消息"></textarea><div class="footer" data-chat-composer-footer="true"><button data-attach>[attach]</button><div data-t3-monitor-slot></div><div class="right"><div data-chat-composer-footer-controls="true"><button data-model>Test model</button></div></div></div></div></form>
<script type=module>
import {attach} from '/monitor/src/host.js';
import {acceptThread,acceptUsage,telemetryStore} from '/monitor/src/store/telemetryStore.js';
import {usageRequest} from '/monitor/src/telemetry.js';
window.hostEscapes=0;
window.addEventListener('keydown', e=>{if(e.key==='Escape') window.hostEscapes++},true);
window.removeMonitor=attach(document.querySelector('form'));
const now = Date.now();
window.switchThread=(id,usedTokens=12500) => acceptThread({
  thread:{id,title:'测试会话 '+id}, environmentId:'test',context:{usedTokens,maxTokens:50000},
  projection:{thread:{id},attempts:[{id:'a',runId:'r'}],messages:[{role:'assistant',runId:'r',createdAt:now-9500,text:'test'}],
    providerTurns:[{id:'t',runAttemptId:'a',model:'Test model',startedAt:now-10000,completedAt:now-1000,
      turnTokenUsage:{usageStatus:'complete',inputTokens:10000,cachedInputTokens:8100,outputTokens:850,reasoningTokens:250}}]}}
);
switchThread('A');
telemetryStore.subscribe(s=>s.selectedTimeRange,()=>{
  const req=usageRequest(telemetryStore.getState());
  const date=new Date(req.range.endMs);date.setMinutes(0,0,0);
  acceptUsage('test',req,{data:{buckets:[{day:req.input.untilDay,hourStart:date.toISOString(),provider:'test',model:'Test model',records:4,costUsd:0.42,totals:{uncachedInputTokens:7000,cachedInputTokens:3000,outputTokens:1000}}]}});
});
</script></html>"""

def intercept(route):
    url = urlsplit(route.request.url)
    if url.hostname != "localhost":
        return route.abort()
    if url.path == "/":
        return route.fulfill(body=html,content_type="text/html")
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
    page.goto("http://localhost/")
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
    height=page.locator('.footer').bounding_box()['height']
    page.set_viewport_size({"width":330,"height":840})
    page.wait_for_timeout(250)
    assert slots.count()<4
    page.set_viewport_size({"width":1160,"height":860})
    page.wait_for_timeout(250)
    assert slots.count()==4 and page.locator('.footer').bounding_box()['height']==height
    cap.hover()
    page.locator('.wm-hover-tip').wait_for()
    cap.click()
    panel.wait_for()
    def shot(name):
        page.wait_for_timeout(420)
        page.screenshot(path=str(dist.parent / ".work" / (name+".png")))
        print(name,panel.inner_text()[:320])
    shot("overview")
    assert '25%' in panel.inner_text() and '81%' in panel.inner_text()
    assert 'Test model' in panel.inner_text()
    page.get_by_text('曲线',exact=True).first.click()
    page.get_by_text('点阵',exact=True).first.click()
    page.get_by_text('列表',exact=True).first.click()
    page.get_by_text("用量统计",exact=True).first.click()
    shot("usage")
    assert '$0.42' in panel.inner_text()
    page.get_by_text('7天',exact=True).first.click()
    page.get_by_text('自定义',exact=True).first.click()
    page.get_by_text("偏好设置",exact=True).first.click()
    shot("settings")
    assert '显示方式' not in panel.inner_text()
    choices=panel.locator('.tm-choices details').first
    choices.locator('summary').click()
    cache=choices.locator('input[value="cache_hit"]')
    cache.uncheck()
    page.wait_for_timeout(250)
    assert slots.count()==3
    cache.check()
    page.wait_for_timeout(250)
    assert slots.count()==4
    page.get_by_text('English',exact=True).first.click()
    page.wait_for_timeout(300)
    assert 'Chat composer' not in panel.inner_text() and 'Settings' in panel.inner_text()
    page.get_by_text('简体中文',exact=True).first.click()
    page.get_by_text("实时监控",exact=True).first.click()
    page.evaluate("switchThread('B',35000)")
    page.set_viewport_size({"width":390,"height":740})
    shot("narrow")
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
