import { createReactiveStore } from '../core/reactive.js';
import {
  formatAgentBadgeText,
  formatAgentLabel,
  formatConversationMeta,
  formatLiveActivityDetail,
  formatLiveActivityLabel,
  getAgentBadgeClass,
} from '../core/formatters.js';
import {
  DEFAULT_HOVER_MODULES,
  DEFAULT_OVERVIEW_MODULES,
  DEFAULT_STEP_TOKEN_COMBO_FORMAT,
  normalizeCliStatusLineSlots,
  normalizeContextAgentMode,
  normalizeFloatingPanelState,
  normalizeHoverModules,
  normalizeModelDisplayMode,
  normalizeOrchestratorIdMode,
  normalizeOverviewModules,
  normalizePluginUpdateMode,
  normalizePopoverWidth,
  normalizePopoverWidthMode,
  normalizeStepTokenComboFormat,
  DEFAULT_WINDOW_MOUNT_MODE,
  normalizeWindowMountMode,
  parseStepTokenComboSegments,
} from '../../shared/settings-normalization.mjs';
export function matchesConsumptionRange(selectedRange, range, customStartMs, customEndMs) {
  if (selectedRange?.key !== range) return false;
  if (range !== 'custom') return true;
  const wantStart = Number(customStartMs || 0);
  const wantEnd = Number(customEndMs || 0);
  if (wantStart > 0 && Number(selectedRange.startMs || 0) !== wantStart) return false;
  if (wantEnd > 0 && Number(selectedRange.endMs || 0) !== wantEnd) return false;
  return true;
}
export const DEFAULT_CLIENT_OVERVIEW_MODULES = DEFAULT_OVERVIEW_MODULES;
export const DEFAULT_CLIENT_HOVER_MODULES = DEFAULT_HOVER_MODULES;
export const DEFAULT_CLIENT_STEP_TOKEN_COMBO_FORMAT = DEFAULT_STEP_TOKEN_COMBO_FORMAT;

export const parseClientStepTokenComboSegments = parseStepTokenComboSegments;
export const normalizeClientStepTokenComboFormat = normalizeStepTokenComboFormat;
export const normalizeClientPopoverWidthMode = normalizePopoverWidthMode;
export const normalizeClientPopoverWidth = normalizePopoverWidth;
export const normalizeClientModelDisplayMode = normalizeModelDisplayMode;
export const normalizeClientContextAgentMode = normalizeContextAgentMode;
export const normalizeClientCliStatusLineSlots = normalizeCliStatusLineSlots;

/**
 * 根据偏好设置返回默认上下文代理目标（`'main'` 锁定主代理，`'auto'` 跟随活跃）。
 *
 * @param {Record<string, any>|null|undefined} settings
 * @returns {'main'|'auto'}
 */
export function getDefaultCtxInspectorAgentId(settings) {
  return normalizeContextAgentMode(settings?.contextAgentMode) === 'auto' ? 'auto' : 'main';
}

/**
 * 计算顶栏挂载胶囊及悬停速览浮窗应使用的上下文代理目标：
 * - 当 `contextAgentMode === 'main'`（默认）时始终锁定 `'main'`，不被后台子代理或面板临时点选带偏；
 * - 当 `contextAgentMode === 'auto'` 时跟随面板当前 `ctxInspectorAgentId`（含手动点选 `主`）。
 *
 * @param {Record<string, any>|null|undefined} telemetry
 * @param {string} [ctxInspectorAgentId='auto']
 * @returns {string}
 */
export function resolveOverlayCtxInspectorAgentId(telemetry, ctxInspectorAgentId = 'auto') {
  if (normalizeContextAgentMode(telemetry?.settings?.contextAgentMode) === 'main') {
    return 'main';
  }
  return ctxInspectorAgentId || 'auto';
}
export const normalizeClientHoverModules = normalizeHoverModules;
export const normalizeClientOverviewModules = normalizeOverviewModules;
export const normalizeClientUpdateMode = normalizePluginUpdateMode;
export const normalizeClientOrchestratorIdMode = normalizeOrchestratorIdMode;
export const normalizeClientWindowMountMode = normalizeWindowMountMode;
export {
  formatAgentBadgeText,
  formatAgentLabel,
  formatConversationMeta,
  formatLiveActivityDetail,
  formatLiveActivityLabel,
  getAgentBadgeClass,
};

/**
 * 在遥测快照中解析宿主当前路由会话 ID（兼容顶层主会话 ID 与子代理/蜂群工蜂 ID）。
 *
 * @param {object|null|undefined} telemetry
 * @param {string} rawRouteId
 * @returns {{ rootConv: object|null, childAgent: object|null, isChildRoute: boolean } | null}
 */
export function resolveHostRouteMatch(telemetry, rawRouteId) {
  const routeLower = String(rawRouteId || '').trim().toLowerCase();
  if (!routeLower || !telemetry) return null;
  const convs = Array.isArray(telemetry.conversations) ? telemetry.conversations : [];
  const actConv = telemetry.activeConversation || null;

  const directRoot =
    convs.find((c) => String(c?.cascadeId || '').toLowerCase() === routeLower) ||
    (String(actConv?.cascadeId || '').toLowerCase() === routeLower ? actConv : null);
  if (directRoot) {
    return { rootConv: directRoot, childAgent: null, isChildRoute: false };
  }

  const activeChild = (actConv?.agents || []).find(
    (a) =>
      !a?.isMain &&
      (String(a?.cascadeId || '').toLowerCase() === routeLower ||
        String(a?.agentId || '').toLowerCase() === routeLower)
  );
  if (activeChild) {
    const parentInList = convs.find(
      (c) => String(c?.cascadeId || '').toLowerCase() === String(actConv?.cascadeId || '').toLowerCase()
    );
    return {
      rootConv: parentInList || actConv,
      childAgent: activeChild,
      isChildRoute: true,
    };
  }

  const memberParent = convs.find(
    (c) =>
      Array.isArray(c?.memberCascadeIds) &&
      c.memberCascadeIds.some((id) => String(id || '').toLowerCase() === routeLower)
  );
  if (memberParent) {
    return { rootConv: memberParent, childAgent: null, isChildRoute: true };
  }
  return null;
}

/**
 * 解析当前选中的主/子代理作用域视图数据与独立上下文窗口检视目标。
 * 同时在客户端按需组装主代理与全部汇总的 `recentSteps`，避免后端 JSON 载荷重复序列化 2-3 倍步骤列表。
 *
 * @param {object|null} telemetry
 * @param {string} [selectedAgentScope='all']
 * @param {string} [ctxInspectorAgentId='auto']
 * @param {boolean} [includeSteps=false] 是否组装调用明细所需的步骤列表
 */
const scopedStepProjectionMemo = new WeakMap();

export function resolveScopedConversation(
  telemetry,
  selectedAgentScope = 'all',
  ctxInspectorAgentId = 'auto',
  includeSteps = false
) {
  const rawActive = telemetry?.activeConversation;
  const active = rawActive || {};
  const agents = Array.isArray(active.agents) && active.agents.length > 0 ? active.agents : [];
  const hasSubagents = Boolean(active.hasSubagents && agents.length > 1);
  const subagents = agents.filter((a) => !a.isMain);
  let mainAgent = agents.find((a) => a.isMain) || active;
  let aggregated = active.aggregated || active;
  let resolvedAgents = agents;

  if (includeSteps) {
    let cached = rawActive && typeof rawActive === 'object' ? scopedStepProjectionMemo.get(rawActive) : null;
    if (!cached) {
      let nextMain = mainAgent;
      let nextAgents = agents;
      if (!Array.isArray(mainAgent.recentSteps) && Array.isArray(active.recentSteps)) {
        nextMain = { ...mainAgent, recentSteps: active.recentSteps };
        if (agents.includes(mainAgent)) {
          nextAgents = agents.map((ag) => (ag === mainAgent ? nextMain : ag));
        }
      }
      let nextAgg = aggregated;
      if (hasSubagents && !Array.isArray(aggregated.recentSteps)) {
        const combined = [];
        for (const ag of nextAgents) {
          const steps = ag.isMain ? ag.recentSteps || active.recentSteps || [] : ag.recentSteps || [];
          for (const step of steps) combined.push(step);
        }
        combined.sort(
          (a, b) =>
            (b.createdAtMs || 0) - (a.createdAtMs || 0) ||
            (b.agentIndex || 0) - (a.agentIndex || 0) ||
            (b.stepIndex || 0) - (a.stepIndex || 0)
        );
        nextAgg = { ...aggregated, recentSteps: combined };
      }
      cached = { mainAgent: nextMain, aggregated: nextAgg, agents: nextAgents };
      if (rawActive && typeof rawActive === 'object') {
        scopedStepProjectionMemo.set(rawActive, cached);
      }
    }
    mainAgent = cached.mainAgent;
    aggregated = cached.aggregated;
    resolvedAgents = cached.agents;
  }

  if (!hasSubagents) {
    const singleScoped =
      includeSteps && !Array.isArray(active.recentSteps) && Array.isArray(mainAgent.recentSteps)
        ? { ...active, recentSteps: mainAgent.recentSteps }
        : active;
    return {
      hasSubagents: false,
      effectiveScope: 'main',
      effectiveCtxScope: 'main',
      agents: resolvedAgents,
      subagents: [],
      mainAgent,
      aggregated,
      scopedConv: singleScoped,
      ctxAgent: mainAgent,
    };
  }

  const isValidSub = subagents.some((s) => s.agentId === selectedAgentScope);
  const effectiveScope =
    selectedAgentScope === 'main'
      ? 'main'
      : isValidSub
        ? selectedAgentScope
        : 'all';

  const scopedConv =
    effectiveScope === 'all'
      ? aggregated
      : resolvedAgents.find((a) => a.agentId === effectiveScope) || mainAgent;

  let ctxAgent = scopedConv;
  let effectiveCtxScope = effectiveScope;
  if (effectiveScope === 'all') {
    if (ctxInspectorAgentId && ctxInspectorAgentId !== 'auto') {
      const matched = resolvedAgents.find((a) => a.agentId === ctxInspectorAgentId);
      if (matched) {
        ctxAgent = matched;
        effectiveCtxScope = matched.agentId;
      } else {
        effectiveCtxScope = 'auto';
      }
    } else {
      effectiveCtxScope = 'auto';
    }
    if (effectiveCtxScope === 'auto') {
      ctxAgent =
        resolvedAgents.find((a) => !a.isSideQuestion && a.agentId === aggregated.activeAgentId) ||
        resolvedAgents.find((a) => !a.isSideQuestion && a.isRunning) ||
        mainAgent;
    }
  }

  return {
    hasSubagents: true,
    effectiveScope,
    effectiveCtxScope,
    agents: resolvedAgents,
    subagents,
    mainAgent,
    aggregated,
    scopedConv,
    ctxAgent,
  };
}

/**
 * 判断宿主系统是否为 macOS (`darwin`)：优先读取后端遥测或双栖桥接注入的 `platform`，首帧缺省时回退 UA/平台标识。
 *
 * @param {Record<string, any>|null|undefined} telemetry
 * @returns {boolean}
 */
export function isMacHostPlatform(telemetry) {
  const p = String(telemetry?.hostPlatform || '')
    .trim()
    .toLowerCase();
  if (p) return p === 'darwin';
  if (typeof navigator !== 'undefined') {
    const ua = String(navigator.platform || navigator.userAgent || '');
    return /\b(?:mac|darwin)\b|macintosh|mac\s*os/i.test(ua);
  }
  return false;
}

import { conversation, aggregate } from '../telemetry.js';
import { uiStore } from './uiStore.js';
import { setI18nLanguage } from '../i18n/index.js';

const preferences = 't3-monitor.preferences.v1';
function normalize(raw = {}) {
  return {
    language: raw?.language || 'auto', themeAccent: raw?.themeAccent || 'host',
    fontScale: raw?.fontScale || 'md', modernUi: true, uiTheme: raw?.uiTheme || 'liquid_glass',
    modelDisplayMode: normalizeModelDisplayMode(raw?.modelDisplayMode),
    showUpstreamModel: raw?.modelDisplayMode === 'upstream',
    windowMountMode: 'composer', enableWindowOverlay: true, pluginUpdateMode: 'off',
    showTopbarMultiSession: true,
  };
}
let settings = normalize();
try { settings = normalize(JSON.parse(globalThis.localStorage?.getItem(preferences) || '{}')); } catch {}
export const telemetryStore = createReactiveStore({
  selectedConversationId: '', hostRouteConversationId: '', selectedTimeRange: 'today',
  customStartMs: Date.now() - 86400000, customEndMs: Date.now(), settingsResetSeq: 0,
  syncState: 'idle', telemetry: null, refresh: 0,
});
const history = new Map();
let env, activeId = '', usage = {}, directory = new Map();
let readyUsageRequest = null;
export const extractHostRouteCascadeId = () => activeId;

// The shell may keep a rolled-back child's lineage even after navigation.
// Correct only affected children, leaving new siblings and new runs live.
function correctedRow(row) {
  const detail=history.get(row.cascadeId);
  if (!detail?.rolledChildren?.size || !row.subagents?.length) return row;
  const children=[];
  for (const sub of row.subagents) {
    if (!detail.rolledChildren.has(sub.cascadeId) || sub.isRunning) children.push(sub);
    else {
      const kept=detail.subagents.find(s=>s.cascadeId===sub.cascadeId);
      if (kept) children.push({...sub,stepCount:kept.stepCount});
    }
  }
  return {...row,subagents:children,subagentCount:children.length,
    memberCascadeIds:children.map(s=>s.cascadeId),
    totalStepCount:children.reduce((n,s)=>n+(s.stepCount || 0),row.stepCount ?? detail.stepCount ?? 0)};
}

function publish() {
  const selected = telemetryStore.getState().selectedConversationId;
  const id = selected || activeId;
  const activeConversation = history.get(id) || {...directory.get(id),cascadeId:id,loading:true,recentSteps:[]};
  const current = activeConversation?.cascadeId;
  const runningConversations = [];
  const rows=[...directory.values()].map(correctedRow);
  for (const row of rows) {
    if (row.parentId && directory.has(row.parentId)) continue;
    const live=row.cascadeId===current ? activeConversation : row.cascadeId===activeId ? history.get(activeId) : null;
    const item=live && !live.loading ? {...row,...live} : row;
    if (item.isRunning) runningConversations.push({...item,isCurrentSelected:row.cascadeId===current});
  }
  const conversations = directory.size ? rows.map(c => {
    const detail=history.get(c.cascadeId);
    if (!detail) return c;
    const row={...detail,...c,stepCount:c.stepCount ?? detail.stepCount};
    // A rollback can remove the last child. Zero is an explicit correction,
    // even when the directory still has the old lineage.
    if ((c.cascadeId===current || c.cascadeId===activeId) && !detail.loading) {
      row.stepCount=detail.stepCount ?? row.stepCount;
      row.subagentCount=detail.subagentCount;
      row.totalStepCount=detail.totalStepCount ?? row.stepCount;
      row.subagents=detail.subagents;
      row.runningSubagentCount=detail.runningSubagentCount;
      row.isRunning=detail.isRunning;
    }
    return row;
  })
    : [...history.values()].reverse().filter(c => c.cascadeId);
  telemetryStore.setState({
    hostRouteConversationId: activeId,
    telemetry: { settings, activeConversation, conversations, runningConversations, ...usage },
  }, { sync: true });
}

export function acceptThread(snapshot) {
  if (snapshot.directory) directory = snapshot.directory;
  const selectedId=telemetryStore.getState().selectedConversationId;
  if (snapshot.directory && selectedId && !directory.has(selectedId)) {
    history.delete(selectedId);
    telemetryStore.setState({selectedConversationId:''});
  }
  const next = conversation(snapshot);
  if (env !== snapshot.environmentId || activeId !== next.cascadeId) {
    if (env !== snapshot.environmentId) {
      env = snapshot.environmentId;
      history.clear();
      directory = snapshot.directory || new Map();
      usage = {};
      readyUsageRequest = null;
    }
    // Cached views are snapshots. Only the active projection is live.
    for (const c of history.values()) {
      if (c.isRunning) history.set(c.cascadeId, {...c, isRunning:false, isMainRunning:false, mainActivity:null});
    }
    activeId = next.cascadeId;
    telemetryStore.setState({selectedConversationId: ''});
    uiStore.setState({selectedAgentScope: 'all', ctxInspectorAgentId: 'main'});
  }
  if (snapshot.selected) {
    const selected = conversation(snapshot.selected);
    if (!selected.loading || !history.has(selected.cascadeId)) history.set(selected.cascadeId,selected);
  }
  if (!next.loading || !history.has(activeId)) {
    history.delete(activeId);
    history.set(activeId, next);
  }
  while (history.size > 32) {
    const victim = [...history.keys()].find(k => k !== activeId && k !== snapshot.selected?.threadId);
    history.delete(victim);
  }
  publish();
}

function canReuseUsage(previous, next) {
  if (!previous || previous.input.timeZone !== next.input.timeZone) return false;
  const { key, startMs, endMs } = next.range;
  if (!matchesConsumptionRange(previous.range, key, startMs, endMs)) return false;
  // A rolling window advances on every query. Calendar presets expire at midnight.
  if (key === '24h') return previous.range.endMs > startMs && previous.range.startMs < endMs;
  return previous.input.sinceDay === next.input.sinceDay && previous.input.untilDay === next.input.untilDay;
}

export function acceptUsage(environmentId, request, result) {
  const s = telemetryStore.getState();
  if (environmentId !== env || !matchesConsumptionRange(request.range, s.selectedTimeRange,
      s.customStartMs, s.customEndMs)) return;
  const summary = result.data;
  const status = result.error ? 'error' : !summary ? 'loading' :
    summary.accessRequests?.length ? 'restricted' : 'ready';
  // Re-entering the tab re-subscribes to T3. Keep the last complete render
  // until that query resolves, including during periodic background refreshes.
  if (status === 'loading' && result.isPending && canReuseUsage(readyUsageRequest, request)) return;
  readyUsageRequest = status === 'ready' ? request : null;
  usage = { ...(readyUsageRequest ? aggregate(summary, request) : {}), usageState: status };
  telemetryStore.setState({syncState: result.error ? 'error' : result.isPending ? 'syncing' : 'idle'});
  publish();
}
export function selectConsumptionTimeRange(selectedTimeRange, custom = {}) {
  const s = telemetryStore.getState();
  telemetryStore.setState({selectedTimeRange, customStartMs: custom.customStartMs ?? s.customStartMs,
    customEndMs: custom.customEndMs ?? s.customEndMs});
}
export function selectConversation(id) {
  uiStore.setState({selectedAgentScope:'all',ctxInspectorAgentId:'main'});
  telemetryStore.setState({selectedConversationId: (history.has(id) || directory.has(id)) ? id : ''});
  publish();
}
export async function saveSettingsPatch(patch) {
  const next = normalize({...settings, ...patch});
  localStorage.setItem(preferences, JSON.stringify(next));
  settings = next;
  setI18nLanguage(next.language);
  publish();
  return {ok: true, settings};
}
export async function resetAllSettings() {
  const result = await saveSettingsPatch(normalize());
  telemetryStore.setState(s => ({settingsResetSeq: s.settingsResetSeq + 1}));
  return result;
}
export async function fetchTelemetry({force} = {}) {
  if (force) telemetryStore.setState(s => ({refresh:s.refresh + 1}));
  publish();
  return telemetryStore.getState().telemetry;
}
export const wakeTelemetryLoop = publish;
export const prefetchConsumptionPresets = () => Promise.resolve(false);
export const triggerPluginUpdate = async () => ({ok:false});
