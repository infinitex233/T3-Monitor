import {
  LOCAL_ENDPOINT_ID,
  WINDOW_BRIDGE_ENDPOINT_KEY,

  WINDOW_OVERLAY_KEY,
  WINDOW_OVERLAY_METHODS,
} from '../../../shared/window-bridge-protocol.mjs';
import { App } from '../../App.js';
import { onMonitorEscape } from '../../escape.js';
import {
  PANEL_SCALE_FACTORS,
  applyAppearanceToRoot,
  normalizeClientFontScale,
  readElementAxisScale,
  readElementCssZoom,
  readUntransformedAnchorRect,
  resolveSettingsModernUi,
  resolveSettingsUiTheme,
} from '../../core/appearance.js';

export { readUntransformedAnchorRect };
import {
  h,
  isEventInside,
  patchAttr,
  patchClasses,
  patchText,
} from '../../core/domPatch.js';

import { i18nStore, setI18nLanguage, t } from '../../i18n/index.js';
import { createBrandIcon, createSvgIcon, patchSvgIcon } from '../../icons/SvgIcon.js';
import {
  buildCapsuleSlotContext,
  createCapsuleSlotNode,
  patchCapsuleOdometerText,
  resolveMultiSessionCapsuleState,
  syncCapsuleSlotNodes,
} from '../widgets/CapsuleBarWidget.js';
import { LiveActivityWidget } from '../widgets/LiveActivityWidget.js';
import { createDynamicWidgetHost } from '../../registries/widgetRegistry.js';
import {
  extractHostRouteCascadeId,
  fetchTelemetry,
  getDefaultCtxInspectorAgentId,
  isMacHostPlatform,
  normalizeClientHoverModules,
  normalizeClientPopoverWidth,
  normalizeClientPopoverWidthMode,
  normalizeClientUpdateMode,
  normalizeClientWindowMountMode,

  resolveHostRouteMatch,
  resolveOverlayCtxInspectorAgentId,
  resolveScopedConversation,
  saveSettingsPatch,
  selectConversation,
  wakeTelemetryLoop,
  telemetryStore,
  triggerPluginUpdate,
} from '../../store/telemetryStore.js';
import { uiStore } from '../../store/uiStore.js';

import {
  CAPSULE_HOST_ID,
  PORTAL_HOST_ID,
  attachShadowStyles,
  computeCapsuleLayoutMode,
} from './overlayHostAnchors.js';
export { computeCapsuleLayoutMode };

const FLOATING_CARD_WIDTH = 522;
const POPOVER_BASE_WIDTH = 540;
const POPOVER_MAX_AUTO_WIDTH = 960;
const MULTI_PANEL_WIDTH = 464;

function scaleRectToLocal(rect, zoom) {
  if (!rect || zoom === 1) return rect;
  return {
    left: Number(rect.left || 0) / zoom,
    right: Number(rect.right || 0) / zoom,
    top: Number(rect.top || 0) / zoom,
    bottom: Number(rect.bottom || 0) / zoom,
    width: Number(rect.width || 0) / zoom,
    height: Number(rect.height || 0) / zoom,
  };
}

/**
 * Measures the intrinsic unscaled `max-content` width of a step table without
 * letting virtual-table column locks (`is-cols-locked`, inline `th.style.width`,
 * `table.style.minWidth`) or CSS `zoom`/`transform` scaling feed back into
 * auto-width popover sizing.
 */
export function measureNaturalStepTableWidth(tableEl, pane = null, popoverEl = null) {
  if (!tableEl) return 0;
  const scaleX = readElementAxisScale(popoverEl || pane || tableEl, 'x', pane || tableEl);
  if (!tableEl.style) {
    return Math.ceil(Number(tableEl.scrollWidth || tableEl.offsetWidth || 0));
  }
  const wasColsLocked = Boolean(tableEl.classList?.contains?.('is-cols-locked'));
  const prevW = tableEl.style.width || '';
  const prevMinW = tableEl.style.minWidth || '';
  const prevTableLayout = tableEl.style.tableLayout || '';
  const thNodes =
    typeof tableEl.querySelectorAll === 'function' ? tableEl.querySelectorAll('thead th') : [];
  const savedThWidths = [];
  for (const th of thNodes) {
    if (th?.style) {
      savedThWidths.push([th, th.style.width || '']);
      th.style.width = '';
    }
  }
  try {
    if (wasColsLocked) {
      tableEl.classList.remove('is-cols-locked');
    }
    tableEl.style.tableLayout = 'auto';
    tableEl.style.minWidth = '';
    tableEl.style.width = 'max-content';
    const rawRectW = Number(tableEl.getBoundingClientRect?.().width || 0);
    const unscaledRectW = rawRectW > 0 ? rawRectW / scaleX : 0;
    const rawLayoutW = unscaledRectW || Number(tableEl.scrollWidth || tableEl.offsetWidth || 0);
    return rawLayoutW > 0 ? Math.ceil(rawLayoutW) : 0;
  } finally {
    tableEl.style.width = prevW;
    tableEl.style.minWidth = prevMinW;
    tableEl.style.tableLayout = prevTableLayout;
    for (const [th, prevThW] of savedThWidths) {
      th.style.width = prevThW;
    }
    if (wasColsLocked) {
      tableEl.classList.add('is-cols-locked');
    }
  }
}
const COMPOSER_SLOTS = Object.freeze(['tps', 'ttft', 'cache_hit', 'context']);

function resolveEffectiveHoverModules(rawModules) {
  return normalizeClientHoverModules(rawModules);
}


// Only the slot created by ChatComposer may own this capsule.
export function mountWindowOverlay(slot, stylesCss) {

  const resolveRuntimeDockTarget = () => ({ kind: 'composer', titlebar: slot, targetContainer: slot });
  const isDockPlacementSynced = () => slot.isConnected && capsuleHost.parentNode === slot;
  const footer = slot.closest('[data-chat-composer-footer]') || slot.parentElement;
  const measureAvailableTitlebarWidth = () => {
    const start = slot.getBoundingClientRect().left;
    let end = footer.getBoundingClientRect().right;
    // The host flexes the controls wrapper across all remaining space. Only
    // visible interactive children consume that space. Never measure our slot.
    for (const item of footer.querySelectorAll('button,[role="button"],[data-model],select')) {
      if (slot.contains(item) || item.closest('[aria-hidden="true"]')) continue;
      const box = item.getBoundingClientRect();
      if (box.width && box.height && box.right > start && getComputedStyle(item).visibility==='visible')
        end = Math.min(end,box.left);
    }
    return Math.max(0,end-start-6);
  };
  const getLeftSidebarRightEdge = () => 0;
  function ensureCapsuleDocked() {
    if (disposed || !slot.isConnected) return false;
    if (capsuleHost.parentNode !== slot) slot.appendChild(capsuleHost);
    if (!portalHost.isConnected) document.body.appendChild(portalHost);
    appliedDockTarget = resolveRuntimeDockTarget();
    resizeObserver?.observe(footer);
    for (const item of footer.querySelectorAll('[data-chat-composer-footer-controls],button,[role="button"]'))
      if (!slot.contains(item)) resizeObserver?.observe(item);
    updateResponsiveLayout(appliedDockTarget);
    return true;
  }

  if (typeof window === 'undefined' || typeof document === 'undefined') return null;

  // 先读取旧实例缓存的遥测快照与展开态（热升级时无缝承接数据与悬停状态，杜绝闪烁或关开），再安全卸载旧实例
  let carryOverTelemetry = null;
  let carryOverTooltipOpen = false;
  let carryOverPopoverOpen = false;
  let carryOverMultiHoverOpen = false;
  let carryOverMultiPinnedOpen = false;
  let carryOverMountMode = null;
  let carryOverPointer = null;
  try {
    const prevOv = window[WINDOW_OVERLAY_KEY];
    carryOverTelemetry = prevOv?.getTelemetrySnapshot?.() || null;
    carryOverTooltipOpen = Boolean(prevOv?.isHoverOpen?.());
    carryOverPopoverOpen = Boolean(prevOv?.isOpen?.());
    carryOverMultiHoverOpen = Boolean(prevOv?.isMultiHoverOpen?.());
    carryOverMultiPinnedOpen = Boolean(prevOv?.isMultiPinnedOpen?.());
    carryOverMountMode = prevOv?.[WINDOW_OVERLAY_METHODS.getMountMode]?.();
    carryOverPointer = prevOv?.getLastPointer?.() || null;
    prevOv?.[WINDOW_OVERLAY_METHODS.dispose]?.();
  } catch {
    // 忽略旧实例卸载异常
  }
  try {
    document.getElementById(CAPSULE_HOST_ID)?.remove?.();
    document.getElementById(PORTAL_HOST_ID)?.remove?.();
  } catch {
    // 忽略残留节点清理异常
  }

  const bundleVersion = '0.1.0';
  setI18nLanguage(telemetryStore.getState().telemetry?.settings?.language);
  let disposed = false;
  let popoverOpen = false;
  let popoverAnchor = null;
  let tooltipOpen = false;
  let multiOpen = false;
  let multiPinned = false;
  let hoverLeaveTimer = null;
  let multiLeaveTimer = null;
  let hasPointerCoords = Boolean(
    carryOverPointer &&
      Number.isFinite(carryOverPointer.x) &&
      Number.isFinite(carryOverPointer.y)
  );
  let lastPointerX = hasPointerCoords ? carryOverPointer.x : -1;
  let lastPointerY = hasPointerCoords ? carryOverPointer.y : -1;
  let layoutMode = 'wide';
  let observedTitlebar = null;
  let appliedDockTarget = null;
  let dockRafId = 0;
  let lastObservedRouteId = extractHostRouteCascadeId();
  let pollingStarted = false;
  let detailIntentUntil = 0;

  function recordPointerCoords(e) {
    if (e && Number.isFinite(e.clientX) && Number.isFinite(e.clientY)) {
      lastPointerX = e.clientX;
      lastPointerY = e.clientY;
      hasPointerCoords = true;
    }
  }

  function isPointerStillInCapsule() {
    if (!hasPointerCoords || document.hidden || !capsuleBtn.getBoundingClientRect) {
      return false;
    }
    const r = capsuleBtn.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return false;
    let rightBound = r.right;
    if (!topbarUpdateBtn.hasAttribute('hidden') && topbarUpdateBtn.getBoundingClientRect) {
      const ur = topbarUpdateBtn.getBoundingClientRect();
      if (ur.width > 0 && ur.height > 0) {
        rightBound = Math.max(rightBound, ur.right);
      }
    }
    return (
      lastPointerX >= r.left - 1 &&
      lastPointerX <= rightBound + 1 &&
      lastPointerY >= r.top - 1 &&
      lastPointerY <= r.bottom + 1
    );
  }

  function isPointerInMultiZone() {
    if (!hasPointerCoords || document.hidden || multiBtn.hasAttribute('hidden')) {
      return false;
    }
    const bridgePad = multiOpen ? 12 : 1;
    if (multiBtn.getBoundingClientRect) {
      const mr = multiBtn.getBoundingClientRect();
      if (
        mr.width > 0 &&
        mr.height > 0 &&
        lastPointerX >= mr.left - 1 &&
        lastPointerX <= mr.right + 1 &&
        lastPointerY >= mr.top - bridgePad &&
        lastPointerY <= mr.bottom + bridgePad
      ) {
        return true;
      }
    }
    if (multiOpen && multiPanelEl.getBoundingClientRect) {
      const pr = multiPanelEl.getBoundingClientRect();
      if (
        pr.width > 0 &&
        pr.height > 0 &&
        lastPointerX >= pr.left - 1 &&
        lastPointerX <= pr.right + 1 &&
        lastPointerY >= pr.top - 8 &&
        lastPointerY <= pr.bottom + 12
      ) {
        return true;
      }
    }
    return false;
  }

  function scheduleMultiHoverClose() {
    if (multiLeaveTimer) {
      clearTimeout(multiLeaveTimer);
    }
    multiLeaveTimer = setTimeout(() => {
      multiLeaveTimer = null;
      if (disposed || multiPinned || !multiOpen) return;
      let nativeHover = false;
      try {
        nativeHover = Boolean(
          multiBtn.matches?.(':hover') || multiPanelEl.matches?.(':hover')
        );
      } catch {
        nativeHover = false;
      }
      if (nativeHover || isPointerInMultiZone()) {
        return;
      }
      setMultiOpen(false);
    }, 90);
  }

  function inspectSessionInMonitor(cascadeId) {
    if (!cascadeId || cascadeId === 'current') return;
    uiStore.setState({
      activeView: 'overview',
      selectedAgentScope: 'all',
      ctxInspectorAgentId: getDefaultCtxInspectorAgentId(
        telemetryStore.getState().telemetry?.settings
      ),
    });
    void selectConversation(cascadeId);
    setMultiOpen(false);
    setPopoverOpen(true);
  }

  // --- 1. 创建顶栏/输入框双胶囊 Shadow Host（左：多会话实时信息；右：单会话指标胶囊） ---
  const capsuleHost = document.createElement('div');
  capsuleHost.id = CAPSULE_HOST_ID;
  capsuleHost.className = 'wm-capsule-host';
  capsuleHost.setAttribute('data-dock', 'composer');
  capsuleHost.setAttribute('data-layout', layoutMode);
  // 隔离冒泡事件，防止嵌入输入框工具栏时点击或回车误触外层编辑框聚焦或表单提交
  capsuleHost.addEventListener?.('mousedown', (e) => e.stopPropagation?.());
  capsuleHost.addEventListener?.('click', (e) => e.stopPropagation?.());
  capsuleHost.addEventListener?.('keydown', (e) => {
    if (e?.key !== 'Escape') {
      e.stopPropagation?.();
    }
  });
  const capsuleShadow = capsuleHost.attachShadow({ mode: 'open' });
  attachShadowStyles(capsuleShadow, stylesCss, { slimCapsule: true });

  // 左侧无边框多会话实时触发按钮（固定预占宽度，不随运行数跳动）
  const multiDot = h('span', { className: 'wm-multi-dot' });
  const multiLabel = h('span', { className: 'wm-multi-label', text: t('capsule.multiZero') });
  const multiBtn = h(
    'button',
    {
      type: 'button',
      className: 'wm-multi-btn',
      'aria-label': t('capsule.ariaMulti'),
      'aria-expanded': 'false',
      onClick: (e) => {
        e.stopPropagation();
        if (multiOpen && multiPinned) {
          setMultiOpen(false);
        } else {
          setMultiOpen(true, { pinned: true });
        }
      },
      onContextmenu: (e) => {
        e.preventDefault();
        e.stopPropagation();
        void fetchTelemetry({ force: true });
      },
      onMouseenter: (e) => {
        recordPointerCoords(e);
        if (multiLeaveTimer) {
          clearTimeout(multiLeaveTimer);
          multiLeaveTimer = null;
        }
        if (!popoverOpen && !multiPinned) {
          setMultiOpen(true, { pinned: false });
        }
      },
      onMouseleave: (e) => {
        recordPointerCoords(e);
        if (!multiPinned) {
          scheduleMultiHoverClose();
        }
      },
    },
    [multiDot, multiLabel]
  );

  // 构建可复用的预占胶囊槽位节点（由 CapsuleBarWidget 共享创建，支持 1..5 项动态槽位）
  const capsuleSlots = [
    createCapsuleSlotNode(0, 'tps'),
    createCapsuleSlotNode(1, 'ttft'),
    createCapsuleSlotNode(2, 'context'),
    createCapsuleSlotNode(3, 'none'),
    createCapsuleSlotNode(4, 'none'),
  ];
  const capsuleSeps = [
    h('span', { className: 'wm-sep', 'data-sep-for-rank': '2' }),
    h('span', { className: 'wm-sep', 'data-sep-for-rank': '3' }),
    h('span', { className: 'wm-sep', 'data-sep-for-rank': '', hidden: true }),
    h('span', { className: 'wm-sep', 'data-sep-for-rank': '', hidden: true }),
  ];
  let lastShowMulti;
  let lastShowUpdate = false;
  let isTopbarUpdating = false;

  const updateDot = h('span', { className: 'wm-update-dot', hidden: true });
  const topbarUpdateIcon = createSvgIcon('arrow-down', { size: 10 });
  const topbarUpdateLabel = h('span', {
    className: 'wm-update-label',
    text: t('capsule.newVersion'),
  });
  const topbarUpdateBtn = h(
    'button',
    {
      type: 'button',
      className: 'wm-update-btn',
      hidden: true,
      'aria-label': t('capsule.ariaUpdateTitle'),
      title: t('capsule.ariaUpdateTitle'),
      onClick: async (e) => {
        e.stopPropagation();
        if (isTopbarUpdating) return;
        isTopbarUpdating = true;
        patchClasses(topbarUpdateBtn, { 'is-updating': true });
        patchSvgIcon(topbarUpdateIcon, 'refresh');
        patchText(topbarUpdateLabel, t('capsule.updating'));
        patchAttr(topbarUpdateBtn, 'disabled', true);
        try {
          const res = await triggerPluginUpdate();
          if (!res?.ok) {
            uiStore.setState({ activeView: 'settings' });
            setPopoverOpen(true);
          }
        } catch {
          uiStore.setState({ activeView: 'settings' });
          setPopoverOpen(true);
        } finally {
          isTopbarUpdating = false;
          patchClasses(topbarUpdateBtn, { 'is-updating': false });
          patchSvgIcon(topbarUpdateIcon, 'arrow-down');
          patchAttr(topbarUpdateBtn, 'disabled', false);
          const cs = telemetryStore.getState().telemetry?.cloudStatus;
          patchText(
            topbarUpdateLabel,
            cs?.latestPluginVersion ? `v${cs.latestPluginVersion}` : t('capsule.newVersion')
          );
        }
      },
      onMouseenter: (e) => {
        recordPointerCoords(e);
        if (hoverLeaveTimer) {
          clearTimeout(hoverLeaveTimer);
          hoverLeaveTimer = null;
        }
        if (!popoverOpen && !multiPinned) {
          if (multiOpen) {
            setMultiOpen(false);
          }
          setTooltipOpen(true);
        }
      },
      onMouseleave: (e) => {
        recordPointerCoords(e);
        if (hoverLeaveTimer) {
          clearTimeout(hoverLeaveTimer);
        }
        hoverLeaveTimer = setTimeout(() => {
          hoverLeaveTimer = null;
          if (disposed || popoverOpen) return;
          let nativeHover = false;
          try {
            nativeHover = Boolean(
              capsuleBtn.matches?.(':hover') || topbarUpdateBtn.matches?.(':hover')
            );
          } catch {
            nativeHover = false;
          }
          if (nativeHover || isPointerStillInCapsule()) {
            return;
          }
          setTooltipOpen(false);
        }, 40);
      },
    },
    [topbarUpdateIcon, topbarUpdateLabel]
  );

  const capsuleBtn = h(
    'button',
    {
      type: 'button',
      className: 'wm-capsule-btn',
      onPointerdown: primePanelDetails,
      'aria-label': t('capsule.ariaMonitor'),
      'aria-expanded': 'false',
      onClick: (e) => {
        e.stopPropagation();
        setPopoverOpen(!popoverOpen);
      },
      onContextmenu: (e) => {
        e.preventDefault();
        e.stopPropagation();
        void fetchTelemetry({ force: true });
      },
      onMouseenter: (e) => {
        recordPointerCoords(e);
        if (hoverLeaveTimer) {
          clearTimeout(hoverLeaveTimer);
          hoverLeaveTimer = null;
        }
        if (!popoverOpen && !multiPinned) {
          if (multiOpen) {
            setMultiOpen(false);
          }
          setTooltipOpen(true);
        }
      },
      onMouseleave: (e) => {
        recordPointerCoords(e);
        if (hoverLeaveTimer) {
          clearTimeout(hoverLeaveTimer);
        }
        hoverLeaveTimer = setTimeout(() => {
          hoverLeaveTimer = null;
          if (disposed || popoverOpen) return;
          let nativeHover = false;
          try {
            nativeHover = Boolean(
              capsuleBtn.matches?.(':hover') || topbarUpdateBtn.matches?.(':hover')
            );
          } catch {
            nativeHover = false;
          }
          if (nativeHover || isPointerStillInCapsule()) {
            return;
          }
          setTooltipOpen(false);
        }, 40);
      },
    },
    [
      capsuleSlots[0].el,
      capsuleSeps[0],
      capsuleSlots[1].el,
      capsuleSeps[1],
      capsuleSlots[2].el,
      capsuleSeps[2],
      capsuleSlots[3].el,
      capsuleSeps[3],
      capsuleSlots[4].el,
      updateDot,
    ]
  );
  capsuleShadow.appendChild(multiBtn);
  capsuleShadow.appendChild(capsuleBtn);
  capsuleShadow.appendChild(topbarUpdateBtn);

  // --- 2. 创建 Body 顶层浮层 Portal Shadow Host ---
  const portalHost = document.createElement('div');
  portalHost.id = PORTAL_HOST_ID;
  portalHost.className = 'wm-portal-host';
  const portalShadow = portalHost.attachShadow({ mode: 'open' });
  attachShadowStyles(portalShadow, stylesCss, { slimCapsule: false });

  const initialSettings = telemetryStore.getState().telemetry?.settings;
  let lastAppliedMountMode = 'composer';
  let floating = null;

  // 悬停全景概览浮层（完全解耦至 widgetRegistry，由 hoverModules 动态驱动 0..4 个独立组件，零硬编码）
  const hoverUpdateVerText = h('span', { text: t('capsule.hoverNewVerGeneric') });
  const hoverUpdateHintText = h('span', {
    className: 'wm-hover-update-hint',
    text: t('capsule.hoverUpdateHintTopbarGeneric'),
  });
  const hoverUpdateBar = h(
    'div',
    {
      className: 'wm-hover-update-bar',
      hidden: true,
    },
    [
      h('span', { className: 'wm-hover-update-left' }, [
        createSvgIcon('arrow-down', { size: 11 }),
        hoverUpdateVerText,
      ]),
      hoverUpdateHintText,
    ]
  );

  const hoverWidgetsContainer = h('div', { className: 'wm-hover-widgets' });
  const hoverWidgetHost = createDynamicWidgetHost({
    containerEl: hoverWidgetsContainer,
    mode: 'hover',
    isVisibleFn: () => Boolean(tooltipOpen && !disposed),
    getCtxAgentId: () =>
      resolveOverlayCtxInspectorAgentId(
        telemetryStore.getState().telemetry,
        uiStore.getState().ctxInspectorAgentId
      ),
  });

  const hoverTipEl = h(
    'div',
    {
      className: 'wm-hover-tip',
      hidden: true,
    },
    [hoverUpdateBar, hoverWidgetsContainer]
  );

  // 左侧多会话实时看板浮层（受控复用 LiveActivityWidget，保持零硬编码与同一套计时器状态机）
  const multiPinBadge = h('span', {
    className: 'wm-pin-badge',
    hidden: true,
    text: t('multi.pinned'),
  });
  const multiRunningMetaEl = h('span', {
    className: 'panel-meta text-mono',
    text: t('multi.loading'),
  });
  const multiEmptyTextEl = h('span', { text: t('multi.empty') });
  const multiEmptyEl = h('div', { className: 'wm-multi-empty' }, [
    h('span', { className: 'wm-multi-empty-left' }, [
      h('span', { className: 'wm-idle-dot' }),
      multiEmptyTextEl,
    ]),
  ]);
  const multiRunningWidget = LiveActivityWidget({
    defaultExpandRunningSubs: true,
    showSessionExtras: true,
    isVisibleFn: () => Boolean(multiOpen && !document.hidden && !disposed),
    onSelectSession: inspectSessionInMonitor,
    onLayoutChange: () => {
      if (multiOpen) {
        patchClasses(multiPanelEl, { 'is-instant': true });
        positionFloatingElements();
      }
    },
  });

  const multiTitleTextEl = h('span', { text: t('multi.title') });
  const multiHeaderEl = h('div', { className: 'panel-header wm-multi-header' }, [
    h('span', { className: 'panel-title' }, [
      createSvgIcon('pulse', { size: 13 }),
      multiTitleTextEl,
      multiPinBadge,
    ]),
    multiRunningMetaEl,
  ]);

  const multiPanelEl = h(
    'div',
    {
      className: 'wm-multi-panel',
      role: 'dialog',
      'aria-label': t('multi.ariaDialog'),
      hidden: true,
      onMouseenter: (e) => {
        recordPointerCoords(e);
        if (multiLeaveTimer) {
          clearTimeout(multiLeaveTimer);
          multiLeaveTimer = null;
        }
      },
      onMouseleave: (e) => {
        recordPointerCoords(e);
        if (!multiPinned) {
          scheduleMultiHoverClose();
        }
      },
    },
    [multiHeaderEl, multiEmptyEl, multiRunningWidget.el]
  );

  // 完整四标签悬浮容器（首次打开主弹窗时按需懒挂载 App，彻底消除宿主窗口冷启动开销）
  uiStore.setState({ monitorVisible: false });
  let appInstance = null;
  const popoverEl = h(
    'div',
    {
      className: 'wm-popover-panel',
      role: 'dialog',
      'aria-label': t('capsule.ariaMonitor'),
      hidden: true,
    },
    []
  );

  // Dedicated top-level Shadow DOM portal layer for CustomSelect menus so Liquid Glass
  // menus render as siblings of .wm-popover-panel with true backdrop refraction and zero clipping.
  const selectPortalLayerEl = h('div', {
    className: 'wm-select-portal-layer',
    onKeydown: (e) => {
      if (!popoverOpen || e?.defaultPrevented) return;
      appInstance?.el?.__handleShortcutKeydown?.(e);
    },
  });
  const openPortaledSelects = new Set();
  selectPortalLayerEl.__registerPortaledSelect = (entry) => {
    if (!entry) return;
    for (const existing of [...openPortaledSelects]) {
      if (existing === entry) continue;
      openPortaledSelects.delete(existing);
      try {
        existing.close?.();
      } catch {
        // Ignore teardown errors when switching active menus
      }
    }
    openPortaledSelects.add(entry);
  };
  selectPortalLayerEl.__unregisterPortaledSelect = (entry) => {
    openPortaledSelects.delete(entry);
  };
  function closeAllPortaledSelects() {
    for (const entry of [...openPortaledSelects]) {
      try {
        entry.close?.();
      } catch {
        // Ignore teardown errors
      }
    }
    openPortaledSelects.clear();
  }
  function repositionAllPortaledSelects() {
    for (const entry of [...openPortaledSelects]) {
      try {
        entry.reposition?.();
      } catch {
        // Ignore layout errors
      }
    }
  }

  // Use the press-to-click interval for I/O. A cancelled press never opens
  // the panel and falls back to compact polling without another timer.
  function primePanelDetails(event) {
    if (!pollingStarted || disposed || popoverOpen || event.button !== 0 ||
        telemetryStore.getState().telemetry?.scope !== 'capsule') return;
    detailIntentUntil = Date.now() + 500;
    wakeTelemetryLoop();
  }

  function requestPanelDetails() {
    const primed = Date.now() < detailIntentUntil;
    detailIntentUntil = 0;
    const current = telemetryStore.getState().telemetry;
    if (primed && current && current.scope !== 'capsule') return;
    // An in-flight detail request is shared. Supersede any compact poll.
    if (pollingStarted && !disposed) wakeTelemetryLoop();
  }

  function ensureAppMounted() {
    if (!appInstance) {
      appInstance = App();
      popoverEl.appendChild(appInstance.el);
    }
    return appInstance;
  }

  function getFloatingScale() {
    const settings = telemetryStore.getState().telemetry?.settings;
    return PANEL_SCALE_FACTORS[normalizeClientFontScale(settings?.fontScale)] ?? 1;
  }

  function clearPopoverGeometry() {
    for (const prop of ['top', 'bottom', 'left', 'width', 'height', 'maxWidth', 'maxHeight']) {
      popoverEl.style[prop] = '';
    }
    popoverEl.style.removeProperty?.('--wm-popover-w');
    patchClasses(popoverEl, { 'is-above': false, 'is-instant': false });
  }

  function getPortalZoom() {
    return readElementCssZoom(portalHost);
  }

  function getPortalViewport() {
    const zoom = getPortalZoom();
    return {
      zoom,
      width: Math.max(1, Math.floor((Number(window.innerWidth) || 1280) / zoom)),
      height: Math.max(1, Math.floor((Number(window.innerHeight) || 800) / zoom)),
    };
  }

  function syncPortalAppearance(settings) {
    applyAppearanceToRoot(capsuleHost, settings, { includeFontScale: false });
    applyAppearanceToRoot(portalHost, settings, { includeFontScale: true });
    const scaleKey = normalizeClientFontScale(settings?.fontScale);
    const isModernUi = resolveSettingsModernUi(settings);
    const uiThemeAttr =
      isModernUi && resolveSettingsUiTheme(settings) === 'liquid_glass'
        ? 'liquid-glass'
        : 'default';
    const colorScheme = portalHost.getAttribute?.('data-color-scheme') || 'light';
    for (const el of [popoverEl, hoverTipEl, multiPanelEl, selectPortalLayerEl]) {
      if (el.getAttribute?.('data-font-scale') !== scaleKey) {
        el.setAttribute?.('data-font-scale', scaleKey);
      }
      if (el.getAttribute?.('data-color-scheme') !== colorScheme) {
        el.setAttribute?.('data-color-scheme', colorScheme);
      }
      if (el.getAttribute?.('data-ui-theme') !== uiThemeAttr) {
        el.setAttribute?.('data-ui-theme', uiThemeAttr);
      }
      if (isModernUi) {
        if (el.getAttribute?.('data-modern-ui') !== 'true') {
          el.setAttribute?.('data-modern-ui', 'true');
        }
      } else if (el.hasAttribute?.('data-modern-ui')) {
        el.removeAttribute?.('data-modern-ui');
      }
    }
    const nextScale = getFloatingScale();
    const fontScaleChanged = scaleKey !== lastPortalFontScaleKey;
    lastPortalFontScaleKey = scaleKey;
    if (floating && floating.scale !== nextScale) {
      floating.scale = nextScale;
      floating.controller.reflow(true);
    } else if (popoverOpen && fontScaleChanged) {
      refreshActiveViewScrollbars();
    }
  }

  let lastPortalFontScaleKey = normalizeClientFontScale(initialSettings?.fontScale);

  portalShadow.appendChild(multiPanelEl);
  portalShadow.appendChild(hoverTipEl);
  portalShadow.appendChild(popoverEl);
  portalShadow.appendChild(selectPortalLayerEl);
  syncPortalAppearance(initialSettings);
  (document.body || document.documentElement).appendChild(portalHost);

  // --- 3. 几何测量、IDE 主题桥接、顶栏停靠与防溢出定位 ---
  let patchedActionToolbar = null;
  let patchedActionToolbarPrevMargin = '';
  let observedWorkbench = null;
  let themeObserver = null;
  let colorSchemeMql = null;
  let onColorSchemeChange = null;
  const mirroredThemeVars = new Map();
  const mirroredTypographyVars = new Map();

  function isUsableHostFontStack(raw) {
    const val = String(raw || '').trim();
    if (!val) return false;
    const bare = val.replace(/["']/g, '').trim();
    return !/^(?:initial|inherit|unset|revert|serif|sans-serif|monospace|times new roman|arial)$/i.test(
      bare
    );
  }

  function syncHostTypographyVars(rootCs, bodyCs, wbCs) {
    const readProp = (cs, prop, fallbackKey = '') => {
      if (!cs) return '';
      const v = String(cs.getPropertyValue?.(prop) || (fallbackKey ? cs[fallbackKey] : '') || '').trim();
      return isUsableHostFontStack(v) ? v : '';
    };
    const hostFontSans =
      readProp(rootCs, '--font-sans') ||
      readProp(bodyCs, '--font-sans') ||
      readProp(wbCs, '--vscode-font-family') ||
      readProp(bodyCs, 'font-family', 'fontFamily') ||
      readProp(rootCs, 'font-family', 'fontFamily');
    const hostFontMono =
      readProp(rootCs, '--font-mono') ||
      readProp(bodyCs, '--font-mono') ||
      readProp(wbCs, '--vscode-editor-font-family') ||
      readProp(rootCs, '--font-code');

    for (const [cssVar, val] of [
      ['--font-sans', hostFontSans],
      ['--font-mono', hostFontMono],
    ]) {
      const prevVal = mirroredTypographyVars.get(cssVar) || '';
      if (val) {
        if (prevVal !== val) {
          portalHost.style.setProperty?.(cssVar, val);
          mirroredTypographyVars.set(cssVar, val);
        }
      } else if (prevVal) {
        if (typeof portalHost.style.removeProperty === 'function') {
          portalHost.style.removeProperty(cssVar);
        } else {
          portalHost.style.setProperty?.(cssVar, '');
        }
        mirroredTypographyVars.delete(cssVar);
      }
    }
  }

  function restorePatchedActionToolbar() {
    if (!patchedActionToolbar) return;
    try {
      if (patchedActionToolbar.style) {
        patchedActionToolbar.style.marginLeft = patchedActionToolbarPrevMargin;
      }
    } catch {
      // 忽略还原宿主工具栏边距异常
    }
    patchedActionToolbar = null;
    patchedActionToolbarPrevMargin = '';
  }

  function syncWorkbenchThemeVars() {
    if (disposed) return null;
    try {
      if (
        typeof document === 'undefined' ||
        typeof document.querySelector !== 'function' ||
        typeof window.getComputedStyle !== 'function'
      ) {
        return null;
      }
      const workbenchEl = document.querySelector('.monaco-workbench');
      const rootCs = document.documentElement
        ? window.getComputedStyle(document.documentElement)
        : null;
      const bodyCs = document.body ? window.getComputedStyle(document.body) : null;
      const wbOnlyCs = workbenchEl ? window.getComputedStyle(workbenchEl) : null;
      syncHostTypographyVars(rootCs, bodyCs, wbOnlyCs);
      const nativeRootBg = String(
        rootCs?.getPropertyValue?.('--background') ||
          bodyCs?.getPropertyValue?.('--background') ||
          ''
      ).trim();
      if (nativeRootBg) {
        if (mirroredThemeVars.size > 0) {
          for (const k of mirroredThemeVars.keys()) {
            portalHost.style.removeProperty?.(k);
            capsuleHost.style.removeProperty?.(k);
          }
          mirroredThemeVars.clear();
        }
        return workbenchEl || document.documentElement || null;
      }

      const themeSourceEl = workbenchEl || document.documentElement || document.body;
      if (!themeSourceEl) return null;
      const wbCs = window.getComputedStyle(themeSourceEl);
      const pick = (...names) => {
        for (const name of names) {
          const val = String(wbCs?.getPropertyValue?.(name) || '').trim();
          if (val) return val;
        }
        return '';
      };

      const nextVars = [
        [
          '--background',
          pick('--vscode-sideBar-background', '--vscode-editor-background', '--vscode-panel-background'),
        ],
        [
          '--card',
          pick(
            '--vscode-editorWidget-background',
            '--vscode-sideBar-background',
            '--vscode-editor-background'
          ),
        ],
        ['--foreground', pick('--vscode-foreground', '--vscode-editor-foreground')],
        [
          '--muted-foreground',
          pick('--vscode-descriptionForeground', '--vscode-sideBarTitle-foreground'),
        ],
        [
          '--border',
          pick(
            '--vscode-widget-border',
            '--vscode-panel-border',
            '--vscode-commandCenter-border',
            '--vscode-contrastBorder'
          ),
        ],
        [
          '--primary',
          pick('--vscode-textLink-foreground', '--vscode-button-background', '--vscode-focusBorder'),
        ],
        ['--destructive', pick('--vscode-errorForeground', '--vscode-editorError-foreground')],
      ];

      for (const [cssVar, val] of nextVars) {
        const prevVal = mirroredThemeVars.get(cssVar) || '';
        if (val) {
          if (prevVal !== val) {
            portalHost.style.setProperty?.(cssVar, val);
            capsuleHost.style.setProperty?.(cssVar, val);
            mirroredThemeVars.set(cssVar, val);
          }
        } else if (prevVal) {
          if (typeof portalHost.style.removeProperty === 'function') {
            portalHost.style.removeProperty(cssVar);
          } else {
            portalHost.style.setProperty?.(cssVar, '');
          }
          if (typeof capsuleHost.style.removeProperty === 'function') {
            capsuleHost.style.removeProperty(cssVar);
          } else {
            capsuleHost.style.setProperty?.(cssVar, '');
          }
          mirroredThemeVars.delete(cssVar);
        }
      }
      return themeSourceEl;
    } catch {
      return null;
    }
  }

  function ensureWorkbenchThemeObserved() {
    const wb = syncWorkbenchThemeVars();
    syncPortalAppearance(telemetryStore.getState().telemetry?.settings);
    if (wb && wb !== observedWorkbench && themeObserver) {
      observedWorkbench = wb;
      try {
        themeObserver.observe(wb, {
          attributes: true,
          attributeFilter: ['class', 'style', 'data-theme', 'data-color-mode', 'data-vscode-theme-kind'],
        });
      } catch {
        // 忽略工作台属性观察异常
      }
    }
  }


  const isMac = () => isMacHostPlatform(telemetryStore.getState().telemetry);

  function syncCapsuleOsAttr() {
    const nextOs = isMac() ? 'mac' : 'default';
    if (capsuleHost.getAttribute('data-os') !== nextOs) {
      patchAttr(capsuleHost, 'data-os', nextOs);
    }
  }

  function applyAnchoredOverlayLayout(
    panelEl,
    {
      anchorRect,
      align = 'right',
      rightEdge = anchorRect.right,
      defaultWidth,
      fallbackHeight = 320,
      maxHeightCap = 0,
      fixedBelowMinSpace = 0,
      vw,
      vh,
      minLeft,
      isDockComposer,
      portalZoom = 1,
    }
  ) {
    const availW = Math.max(120, Math.min(vw - 24, vw - minLeft - 12));
    panelEl.style.maxWidth = `${availW}px`;
    const rawW =
      Number(panelEl.offsetWidth) ||
      Number(panelEl.getBoundingClientRect?.().width || 0) / portalZoom ||
      defaultWidth;
    const panelW = Math.min(rawW, availW);
    const panelH =
      Number(panelEl.offsetHeight) ||
      Number(panelEl.getBoundingClientRect?.().height || 0) / portalZoom ||
      fallbackHeight;
    const spaceBelow = vh - anchorRect.bottom - 12;
    const spaceAbove = anchorRect.top - 16;
    const openAbove =
      (isDockComposer && spaceAbove > spaceBelow) ||
      (fixedBelowMinSpace > 0
        ? spaceBelow < fixedBelowMinSpace && spaceAbove > spaceBelow
        : anchorRect.bottom + 6 + panelH > vh - 8 && spaceAbove > spaceBelow);

    panelEl.style.height = '';
    if (openAbove) {
      const availAbove = Math.max(48, Math.floor(anchorRect.top - 20));
      const targetH = maxHeightCap > 0 ? Math.min(maxHeightCap, availAbove) : availAbove;
      panelEl.style.maxHeight = `${targetH}px`;
      // Keep the gap even in the frame before ResizeObserver sees a new height.
      panelEl.style.top = 'auto';
      const bottomEdge = Math.max(12 + targetH, Math.round(anchorRect.top - 8));
      panelEl.style.bottom = `calc(100% - ${bottomEdge}px)`;
    } else {
      const minBelowTop = vh >= 120 ? 38 : 12;
      const maxBelowTop = Math.max(minBelowTop, vh - 60);
      const top = Math.max(minBelowTop, Math.min(maxBelowTop, Math.round(anchorRect.bottom + 6)));
      panelEl.style.bottom = '';
      panelEl.style.top = `${top}px`;
      const availBelow = Math.max(48, Math.floor(vh - top - 12));
      const targetH = maxHeightCap > 0 ? Math.min(maxHeightCap, availBelow) : availBelow;
      panelEl.style.maxHeight = `${targetH}px`;
    }
    patchClasses(panelEl, { 'is-above': openAbove });
    let left = align === 'left' ? Math.round(anchorRect.left) : Math.round(rightEdge - panelW);
    left = Math.min(left, vw - panelW - 12);
    left = Math.max(minLeft, left);
    panelEl.style.left = `${left}px`;
  }

  function positionFloatingElements() {
    if (disposed || floating || !capsuleBtn.getBoundingClientRect) return;
    try {
      const measuredBRect = capsuleBtn.getBoundingClientRect();
      if (measuredBRect.width === 0 && measuredBRect.height === 0) return;
      const rawBRect = readUntransformedAnchorRect(capsuleBtn, measuredBRect);
      const portalZoom = getPortalZoom();
      const rawVw = Number(window.innerWidth || 1280);
      const rawVh = Number(window.innerHeight || 800);
      const vw = Math.max(120, Math.floor(rawVw / portalZoom));
      const vh = Math.max(120, Math.floor(rawVh / portalZoom));
      const bRect = scaleRectToLocal(rawBRect, portalZoom);
      const navRight = Math.ceil(getLeftSidebarRightEdge(rawVw) / portalZoom);
      const minLeft = navRight > 0 ? Math.max(12, navRight + 12) : 12;
      const curSettings = telemetryStore.getState().telemetry?.settings;
      const panelScale =
        PANEL_SCALE_FACTORS[normalizeClientFontScale(curSettings?.fontScale)] ?? 1;
      const defaultCardW = Math.min(
        Math.round(FLOATING_CARD_WIDTH * panelScale),
        Math.max(120, vw - 24)
      );
      const defaultMultiW = Math.min(
        Math.round(MULTI_PANEL_WIDTH * panelScale),
        Math.max(120, vw - 24)
      );
      const isDockComposer = capsuleHost.getAttribute('data-dock') === 'composer';

      if (multiOpen) {
        const rawMRect =
          readUntransformedAnchorRect(multiBtn, multiBtn.getBoundingClientRect?.()) || rawBRect;
        const mRect = scaleRectToLocal(rawMRect, portalZoom);
        const anchorRect = mRect.width > 0 || mRect.height > 0 ? mRect : bRect;
        applyAnchoredOverlayLayout(multiPanelEl, {
          anchorRect,
          align: 'left',
          defaultWidth: defaultMultiW,
          fallbackHeight: 320,
          vw,
          vh,
          minLeft,
          isDockComposer,
          portalZoom,
        });
      }

      const rawUpdateRect =
        !topbarUpdateBtn.hasAttribute('hidden') && topbarUpdateBtn.getBoundingClientRect
          ? readUntransformedAnchorRect(topbarUpdateBtn, topbarUpdateBtn.getBoundingClientRect())
          : null;
      const rawRightAnchorEdge = rawUpdateRect
        ? Math.max(rawBRect.right, rawUpdateRect.right || 0)
        : rawBRect.right;
      const rightAnchorEdge = rawRightAnchorEdge / portalZoom;

      if (popoverOpen) {
        // Follow the composer, not the changing widths of its buttons. Keep the
        // initial right edge relative to the footer while the table grows left.
        const footerLeft = footer.getBoundingClientRect().left;
        if (!popoverAnchor || popoverAnchor.viewportWidth !== rawVw || popoverAnchor.zoom !== portalZoom) {
          popoverAnchor = { viewportWidth: rawVw, zoom: portalZoom, offset: rawRightAnchorEdge - footerLeft };
        }
        const maxPopCardW = Math.max(120, Math.min(vw - 24, vw - minLeft - 12));
        const popWidthMode = normalizeClientPopoverWidthMode(curSettings?.popoverWidthMode);
        let desiredPopW = Math.min(Math.round(POPOVER_BASE_WIDTH * panelScale), maxPopCardW);
        if (popWidthMode === 'custom') {
          desiredPopW = Math.min(
            normalizeClientPopoverWidth(curSettings?.popoverWidth),
            maxPopCardW
          );
        } else if (typeof popoverEl.querySelectorAll === 'function') {
          const panes = popoverEl.querySelectorAll('.table-viewport.is-step-table');
          for (const pane of panes) {
            let anc = pane;
            let inHiddenTree = false;
            while (anc && anc !== popoverEl) {
              if (anc.hasAttribute?.('hidden')) {
                inHiddenTree = true;
                break;
              }
              anc = anc.parentElement || anc.parentNode;
            }
            if (inHiddenTree) continue;
            const tableEl = pane.querySelector?.('.steps-data-table') || pane.firstElementChild;
            if (!tableEl) continue;
            const paneClientW = Number(pane.clientWidth || 0);
            const popScaleX = readElementAxisScale(popoverEl, 'x', pane);
            const curPopW = Number(
              popoverEl.offsetWidth ||
                (Number(popoverEl.getBoundingClientRect?.().width || 0) / popScaleX) ||
                POPOVER_BASE_WIDTH
            );
            const naturalTableW = measureNaturalStepTableWidth(tableEl, pane, popoverEl);
            if (naturalTableW > 0) {
              const chromeW =
                paneClientW > 0 && curPopW >= paneClientW
                  ? Math.max(24, curPopW - paneClientW)
                  : 34;
              desiredPopW = Math.max(
                desiredPopW,
                Math.min(POPOVER_MAX_AUTO_WIDTH, maxPopCardW, naturalTableW + chromeW + 4)
              );
            }
          }
        }
        popoverEl.style.setProperty?.('--wm-popover-w', `${desiredPopW}px`);
        popoverEl.style.width = `${desiredPopW}px`;
        applyAnchoredOverlayLayout(popoverEl, {
          anchorRect: bRect,
          align: 'right',
          rightEdge: (footerLeft + popoverAnchor.offset) / portalZoom,
          defaultWidth: desiredPopW,
          fallbackHeight: 620,
          maxHeightCap: 620,
          fixedBelowMinSpace: 360,
          vw,
          vh,
          minLeft,
          isDockComposer,
          portalZoom,
        });
        lastObservedPopoverH = Number(popoverEl.offsetHeight || 0);
        repositionAllPortaledSelects();
      }

      if (tooltipOpen && !popoverOpen && !multiOpen) {
        applyAnchoredOverlayLayout(hoverTipEl, {
          anchorRect: bRect,
          align: 'right',
          rightEdge: rightAnchorEdge,
          defaultWidth: defaultCardW,
          fallbackHeight: 480,
          vw,
          vh,
          minLeft,
          isDockComposer,
          portalZoom,
        });
      }
    } catch {
      // 忽略定位异常
    }
  }

  function updateResponsiveLayout(dockOverride = undefined) {
    if (disposed || lastAppliedMountMode === 'floating' || lastAppliedMountMode === 'sidebar') return;
    const dockTarget = dockOverride === undefined ? resolveRuntimeDockTarget() : dockOverride;
    const avail = measureAvailableTitlebarWidth(dockTarget);
    // Re-measure intrinsic content on every expansion. The zero-width anchor
    // leaves T3's own folding algorithm and the composer height unaffected.
    multiBtn.removeAttribute('data-trim');
    const parts = [...capsuleShadow.querySelectorAll('.wm-cap-slot,.wm-sep,.wm-multi-label')];
    for (const part of parts) part.removeAttribute('data-trim');
    capsuleHost.style.visibility = '';
    const fits = () => capsuleHost.getBoundingClientRect().width + 4 <= avail;
    for (let rank=5;rank>=2 && !fits();rank--) {
      for (const part of parts) {
        if (Number(part.dataset.visRank || part.dataset.sepForRank)===rank)
          part.setAttribute('data-trim','');
      }
    }
    if (!fits()) multiLabel.setAttribute('data-trim','');
    if (!fits()) multiBtn.setAttribute('data-trim','');
    else multiBtn.removeAttribute('data-trim');
    if (!fits()) capsuleHost.style.visibility='hidden';
    if (popoverOpen || tooltipOpen || multiOpen) {
      positionFloatingElements();
    }
  }

  let resizeObserver = null;
  let popoverHeightObserver = null;
  let lastObservedPopoverH = 0;
  let popoverRepositionRafId = 0;

  if (typeof ResizeObserver === 'function') {
    popoverHeightObserver = new ResizeObserver(() => {
      if (disposed || floating || !popoverOpen) return;
      if (!popoverEl.classList?.contains?.('is-above')) return;
      const curH = Number(popoverEl.offsetHeight || 0);
      if (!(curH > 0) || Math.abs(curH - lastObservedPopoverH) < 1) return;
      lastObservedPopoverH = curH;
      if (typeof requestAnimationFrame === 'function') {
        if (popoverRepositionRafId) return;
        popoverRepositionRafId = requestAnimationFrame(() => {
          popoverRepositionRafId = 0;
          if (!disposed && !floating && popoverOpen) {
            positionFloatingElements();
          }
        });
      } else {
        positionFloatingElements();
      }
    });
    try {
      popoverHeightObserver.observe(popoverEl);
    } catch {
      // ignore mock DOM observer setup errors
    }
  }

  function scheduleDockSync() {
    if (disposed) return;
    if (typeof requestAnimationFrame === 'function') {
      if (dockRafId) return;
      dockRafId = requestAnimationFrame(() => {
        dockRafId = 0;
        ensureCapsuleDocked();
      });
    } else {
      ensureCapsuleDocked();
    }
  }

  function refreshActiveViewScrollbars() {
    if (!appInstance) return;
    const activeView = uiStore.getState().activeView;
    const targetView = activeView === 'steps' ? 'overview' : activeView;
    const refs = appInstance.refs;
    if (targetView === 'overview') {
      refs?.overviewView?.refs?.viewScrollbar?.refresh();
      refs?.stepsView?.refs?.refreshStepTableViewport?.();
    } else if (targetView === 'consumption') {
      refs?.consumptionView?.refs?.viewScrollbar?.refresh();
    } else if (targetView === 'settings') {
      refs?.settingsView?.refs?.viewScrollbar?.refresh();
    }
  }

  function setMultiOpen(nextOpen, { pinned = false, instant = false } = {}) {
    const targetOpen = Boolean(nextOpen && !floating && lastAppliedMountMode !== 'sidebar');
    if (targetOpen && multiLeaveTimer) {
      clearTimeout(multiLeaveTimer);
      multiLeaveTimer = null;
    }
    if (targetOpen) {
      setTooltipOpen(false);
      if (pinned && popoverOpen) {
        setPopoverOpen(false);
      }
    }
    const nextPinned = targetOpen ? Boolean(pinned) : false;
    const stateChanged = multiOpen !== targetOpen || multiPinned !== nextPinned;
    multiOpen = targetOpen;
    multiPinned = nextPinned;
    patchClasses(multiBtn, { 'is-open': multiOpen && multiPinned });
    patchAttr(multiBtn, 'aria-expanded', multiOpen ? 'true' : 'false');
    patchAttr(multiPinBadge, 'hidden', !multiPinned);
    if (!stateChanged) return;
    patchClasses(multiPanelEl, { 'is-instant': Boolean(instant && multiOpen) });
    patchAttr(multiPanelEl, 'hidden', !multiOpen);
    if (multiOpen) {
      renderCapsuleTelemetry();
      multiRunningWidget.refs.resumeTicker();
      positionFloatingElements();
      if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(() => positionFloatingElements());
      }
    } else {
      multiRunningWidget.refs.pauseTicker();
    }
  }

  function canOpenHoverTooltip() {
    const curTel = telemetryStore.getState().telemetry;
    const hoverMods = resolveEffectiveHoverModules(curTel?.settings?.hoverModules);
    const curUpdateMode = normalizeClientUpdateMode(
      curTel?.settings?.pluginUpdateMode,
      curTel?.settings?.autoUpdatePlugin
    );
    const hasUpd = Boolean(curTel?.cloudStatus?.updateAvailable) && curUpdateMode !== 'off';
    return hoverMods.length > 0 || hasUpd;
  }

  function setTooltipOpen(nextOpen, { instant = false } = {}) {
    const targetOpen = Boolean(
      nextOpen && !floating && lastAppliedMountMode !== 'sidebar' &&
      !popoverOpen && !(multiOpen && multiPinned) && canOpenHoverTooltip()
    );
    if (targetOpen && hoverLeaveTimer) {
      clearTimeout(hoverLeaveTimer);
      hoverLeaveTimer = null;
    }
    if (targetOpen && multiOpen && !multiPinned) {
      setMultiOpen(false);
    }
    if (tooltipOpen === targetOpen) return;
    tooltipOpen = targetOpen;
    patchClasses(hoverTipEl, { 'is-instant': Boolean(instant && targetOpen) });
    patchAttr(hoverTipEl, 'hidden', !tooltipOpen);
    if (tooltipOpen) {
      renderHoverWidgets();
      hoverWidgetHost.resumeTickers();
      positionFloatingElements();
      if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(() => positionFloatingElements());
      }
    } else {
      hoverWidgetHost.pauseTickers();
    }
  }

  function setPopoverOpen(nextOpen, { instant = false } = {}) {
    if (floating) {
      floating.controller.setCollapsed(!nextOpen);
      return;
    }
    const targetOpen = Boolean(nextOpen && lastAppliedMountMode !== 'sidebar' &&
      lastAppliedMountMode !== 'floating');
    if (targetOpen) {
      setTooltipOpen(false);
      if (multiOpen) {
        setMultiOpen(false);
      }
    }
    if (popoverOpen === targetOpen) return;
    popoverOpen = targetOpen;
    if (!popoverOpen) {
      popoverAnchor = null;
      closeAllPortaledSelects();
    }
    if (popoverOpen) {
      requestPanelDetails();
      ensureAppMounted();
    }
    patchClasses(capsuleBtn, { 'is-open': popoverOpen });
    patchClasses(popoverEl, { 'is-instant': Boolean(instant && popoverOpen) });
    patchAttr(capsuleBtn, 'aria-expanded', popoverOpen ? 'true' : 'false');
    patchAttr(popoverEl, 'hidden', !popoverOpen);
    uiStore.setState({ monitorVisible: popoverOpen && !document.hidden }, { sync: true });
    if (popoverOpen) {
      positionFloatingElements();
      if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(() => {
          positionFloatingElements();
          refreshActiveViewScrollbars();
        });
      } else {
        refreshActiveViewScrollbars();
      }
    }
  }

  function applyCapsuleSlots(slotKeys, slotCtx) {
    syncCapsuleSlotNodes(capsuleSlots, capsuleSeps, slotKeys, slotCtx, { layoutMode });
  }

  function renderMultiRunningPanel(
    rawRunningList,
    runningCount,
    runningSubCount,
    hostRouteConversationId,
    runningSwarmCount = 0
  ) {
    if (!multiOpen || document.hidden) {
      multiRunningWidget.refs.pauseTicker();
      return;
    }
    const isPureSwarm = runningSubCount > 0 && runningSwarmCount === runningSubCount;
    patchText(
      multiRunningMetaEl,
      runningCount > 0
        ? runningSubCount > 0
          ? t(isPureSwarm ? 'multi.metaWithSwarm' : 'multi.metaWithSubs', {
              main: runningCount,
              subs: runningSubCount,
            })
          : t('multi.metaMainOnly', { main: runningCount })
        : t('multi.allIdle')
    );
    patchAttr(multiEmptyEl, 'hidden', runningCount > 0);
    multiRunningWidget.refs.update({
      items: rawRunningList,
      hostRouteConversationId,
    });
  }

  function renderHoverWidgets() {
    const { telemetry } = telemetryStore.getState();
    hoverWidgetHost.update({
      moduleKeys: resolveEffectiveHoverModules(telemetry?.settings?.hoverModules),
      data: telemetry,
    });
  }

  // --- 4. 实时遥测状态绑定（双胶囊与多会话/动态组件浮层就地更新，零硬编码、零布局跳动） ---
  function renderCapsuleTelemetry() {
    if (disposed) return;
    const telSt = telemetryStore.getState();
    const uiSt = uiStore.getState();
    const telemetry = telSt.telemetry;

    setI18nLanguage(telemetry?.settings?.language);
    syncPortalAppearance(telemetry?.settings);
    syncCapsuleOsAttr();

    const showMulti = telemetry?.settings?.showTopbarMultiSession !== false;
    patchAttr(multiBtn, 'hidden', !showMulti);
    patchAttr(capsuleHost, 'data-multi', showMulti ? 'on' : 'off');
    if (!showMulti && multiOpen) {
      setMultiOpen(false);
    }

    if (showMulti !== lastShowMulti) {
      lastShowMulti = showMulti;
      updateResponsiveLayout();
    }

    if (!telemetry) {
      if (tooltipOpen) renderHoverWidgets();
      patchClasses(multiBtn, { 'is-running': false, 'is-waiting': false });
      patchCapsuleOdometerText(multiLabel, t('capsule.multiZero'), {
        resetKey: 'multi',
        animate: showMulti && layoutMode !== 'minimal' && layoutMode !== 'ring-only',
        groupKeys: ['running'],
      });
      patchText(multiRunningMetaEl, t('multi.loading'));
      multiRunningWidget.refs.update({ items: [] });

      applyCapsuleSlots(COMPOSER_SLOTS, { hasTelemetry: false });
      return;
    }

    const overlayCtxAgentId = resolveOverlayCtxInspectorAgentId(
      telemetry,
      uiSt.ctxInspectorAgentId
    );
    const { agents, scopedConv: overviewScopedConv, ctxAgent, aggregated } =
      resolveScopedConversation(telemetry, 'all', overlayCtxAgentId);
    const { scopedConv: capsuleScopedConv } = resolveScopedConversation(
      telemetry,
      uiSt.selectedAgentScope,
      overlayCtxAgentId
    );
    const overviewActive = overviewScopedConv || telemetry.activeConversation || {};
    const slotCtx = buildCapsuleSlotContext(telemetry, {
      scopedConv: capsuleScopedConv,
      overviewConv: overviewActive,
      ctxAgent,
      aggregated,
    });
    const {
      rawRunningList,
      runningCount,
      runningSubCount,
      runningSwarmCount,
      hasWaiting,
      multiBtnText,
    } = resolveMultiSessionCapsuleState(telemetry, {
      agents,
      aggregated,
      latestTokPerSec: overviewActive.latestTokPerSec ?? overviewActive.lastKnownTokPerSec ?? null,
      contextUsedPct: slotCtx.usedPct,
    });


    patchClasses(multiBtn, {
      'is-running': runningCount > 0 && !hasWaiting,
      'is-waiting': runningCount > 0 && hasWaiting,
    });
    const isPureSwarmSubs = runningSubCount > 0 && runningSwarmCount === runningSubCount;
    patchCapsuleOdometerText(multiLabel, multiBtnText, {
      resetKey: 'multi',
      animate: showMulti && layoutMode !== 'minimal' && layoutMode !== 'ring-only',
      groupKeys:
        runningSubCount > 0
          ? ['running', isPureSwarmSubs ? 'swarm' : 'subs']
          : ['running'],
    });

    renderMultiRunningPanel(
      rawRunningList,
      runningCount,
      runningSubCount,
      telSt.hostRouteConversationId,
      runningSwarmCount
    );

    patchClasses(capsuleBtn, { 'is-running': slotCtx.isRunning });
    applyCapsuleSlots(COMPOSER_SLOTS, slotCtx);

    const updateMode = normalizeClientUpdateMode(
      telemetry.settings?.pluginUpdateMode,
      telemetry.settings?.autoUpdatePlugin
    );
    const showUpdatePrompt =
      Boolean(telemetry.cloudStatus?.updateAvailable) && updateMode !== 'off';
    const latestVer = telemetry.cloudStatus?.latestPluginVersion || '';
    patchAttr(updateDot, 'hidden', !showUpdatePrompt);
    patchAttr(topbarUpdateBtn, 'hidden', !showUpdatePrompt);
    patchAttr(hoverUpdateBar, 'hidden', !showUpdatePrompt);
    if (showUpdatePrompt) {
      if (!isTopbarUpdating) {
        patchText(topbarUpdateLabel, latestVer ? `v${latestVer}` : t('capsule.newVersion'));
      }
      patchAttr(topbarUpdateBtn, 'title', t('capsule.ariaUpdateTitle'));
      patchText(
        hoverUpdateVerText,
        latestVer
          ? t('capsule.hoverNewVer', { ver: latestVer })
          : t('capsule.hoverNewVerGeneric')
      );
      const isComposerDock = capsuleHost.getAttribute('data-dock') === 'composer';
      patchText(
        hoverUpdateHintText,
        latestVer
          ? isComposerDock
            ? t('capsule.hoverUpdateHintComposer', { ver: latestVer })
            : t('capsule.hoverUpdateHintTopbar', { ver: latestVer })
          : isComposerDock
            ? t('capsule.hoverUpdateHintComposerGeneric')
            : t('capsule.hoverUpdateHintTopbarGeneric')
      );
    }
    updateResponsiveLayout();
    if (showUpdatePrompt !== lastShowUpdate) {
      lastShowUpdate = showUpdatePrompt;
      updateResponsiveLayout();
    }

    // --- 同步动态悬停组件宿主（0 项且无更新提示时自动关闭悬停窗，点击完整浮窗不受影响） ---
    const hoverModuleKeys = resolveEffectiveHoverModules(telemetry.settings?.hoverModules);
    patchAttr(hoverWidgetsContainer, 'hidden', hoverModuleKeys.length === 0);
    if (hoverModuleKeys.length === 0 && !showUpdatePrompt && tooltipOpen) {
      setTooltipOpen(false);
    }
    if (tooltipOpen) {
      renderHoverWidgets();
      positionFloatingElements();
    }
  }

  const unsubStore = telemetryStore.subscribe(
    (st) => ({
      syncState: st.syncState,
      telemetry: st.telemetry,
      selectedConversationId: st.selectedConversationId,
      settingsResetSeq: st.settingsResetSeq,
    }),
    () => {
      renderCapsuleTelemetry();
      if (popoverOpen) {
        // The lazy table subscribes after the shell. Measure its new rows
        // before paint instead of waiting for an unrelated telemetry update.
        queueMicrotask(() => {
          if (!disposed && popoverOpen) positionFloatingElements();
        });
      }
    }
  );

  const unsubUiScope = uiStore.subscribe(
    (st) => ({
      selectedAgentScope: st.selectedAgentScope,
      ctxInspectorAgentId: st.ctxInspectorAgentId,
      activeView: st.activeView,
      stepsViewMode: st.stepsViewMode,
    }),
    () => {
      renderCapsuleTelemetry();
      if (popoverOpen) {
        positionFloatingElements();
        if (typeof requestAnimationFrame === 'function') {
          requestAnimationFrame(() => {
            if (!disposed && popoverOpen) {
              positionFloatingElements();
              refreshActiveViewScrollbars();
            }
          });
        }
      }
    }
  );

  const unsubI18n = i18nStore.subscribe(
    (st) => st.locale,
    (locale) => {
      capsuleHost.lang = locale;
      portalHost.lang = locale;
      patchAttr(multiBtn, 'aria-label', t('capsule.ariaMulti'));
      patchAttr(capsuleBtn, 'aria-label', t('capsule.ariaMonitor'));
      patchAttr(topbarUpdateBtn, 'aria-label', t('capsule.ariaUpdateTitle'));
      patchAttr(topbarUpdateBtn, 'title', t('capsule.ariaUpdateTitle'));
      patchAttr(multiPanelEl, 'aria-label', t('multi.ariaDialog'));
      patchAttr(popoverEl, 'aria-label', t('capsule.ariaMonitor'));
      patchText(multiPinBadge, t('multi.pinned'));
      patchText(multiEmptyTextEl, t('multi.empty'));
      patchText(multiTitleTextEl, t('multi.title'));
      renderCapsuleTelemetry();
    }
  );

  // --- 5. 宿主会话路由跟随与全局交互监听 ---
  function syncHostRouteIfChanged({ resuming = false } = {}) {
    if (disposed) return;
    const currentRouteId = extractHostRouteCascadeId();
    if (currentRouteId === lastObservedRouteId) return;
    lastObservedRouteId = currentRouteId;
    appliedDockTarget = null;
    const st = telemetryStore.getState();
    const activeCascadeId = String(st.telemetry?.activeConversation?.cascadeId || '').trim();
    const isSameActiveRoot =
      Boolean(activeCascadeId) &&
      Boolean(currentRouteId) &&
      currentRouteId.toLowerCase() === activeCascadeId.toLowerCase();
    const isChildOfActiveRoot =
      Boolean(currentRouteId) &&
      Boolean(resolveHostRouteMatch(st.telemetry, currentRouteId)?.isChildRoute);
    const shouldPreserveSameSession =
      !currentRouteId || isSameActiveRoot || isChildOfActiveRoot;
    const nextSelectedId =
      currentRouteId && st.selectedConversationId && st.selectedConversationId !== currentRouteId
        ? ''
        : st.selectedConversationId;
    if (!shouldPreserveSameSession) {
      uiStore.setState({
        selectedAgentScope: 'all',
        ctxInspectorAgentId: getDefaultCtxInspectorAgentId(st.telemetry?.settings),
      });
    }
    void selectConversation(nextSelectedId, {
      hostRouteConversationId: currentRouteId,
      refreshAll: resuming,
    });
  }

  const onDocMouseDown = (e) => {
    if (floating) return;
    if (
      popoverOpen &&
      !isEventInside(e, popoverEl) &&
      !isEventInside(e, selectPortalLayerEl) &&
      !isEventInside(e, capsuleHost)
    ) {
      setPopoverOpen(false);
    }
    if (multiOpen && !isEventInside(e, multiPanelEl) && !isEventInside(e, capsuleHost)) {
      setMultiOpen(false);
    }
  };

  const offEscape = onMonitorEscape(() => {
    if (floating || !(popoverOpen || multiOpen || tooltipOpen)) return false;
    if (popoverOpen) setPopoverOpen(false);
    if (multiOpen) setMultiOpen(false);
    if (tooltipOpen) setTooltipOpen(false);
    return true;
  });

  const onWindowPointerMove = (e) => recordPointerCoords(e);
  const onWindowBlur = () => {
    hasPointerCoords = false;
    if (tooltipOpen) {
      setTooltipOpen(false);
    }
    if (multiOpen && !multiPinned) {
      setMultiOpen(false);
    }
  };
  const onWindowResize = () => {
    if (floating) floating.controller.reflow();
    else updateResponsiveLayout();
  };
  const onPopState = () => syncHostRouteIfChanged();
  const onDocFocusIn = () => syncHostRouteIfChanged();
  const onVisibilityChange = () => {
    if (document.hidden) {
      uiStore.setState({ monitorVisible: false });
      multiRunningWidget.refs.pauseTicker();
      hasPointerCoords = false;
      if (tooltipOpen) {
        setTooltipOpen(false);
      }
      if (multiOpen && !multiPinned) {
        setMultiOpen(false);
      }
      return;
    }
    if (!document.hidden && !disposed) {
      scheduleHostDomMutationCheck();
      uiStore.setState({ monitorVisible: popoverOpen });
      if (multiOpen) renderCapsuleTelemetry();
      // Reuse the route refresh for the first foreground poll and reset the
      // hidden-window timer even when the route has not changed.
      syncHostRouteIfChanged({ resuming: true });
      wakeTelemetryLoop();
    }
  };

  let hostDomObserver = null;
  let hostDomRafId = 0;
  let hostDomMicrotaskPending = false;
  function flushHostDomMutationCheck() {
    if (disposed || document.hidden) return;
    syncHostRouteIfChanged();
    if (!observedWorkbench) {
      ensureWorkbenchThemeObserved();
    }
    // Streaming chat mutations usually leave the composer and titlebar in place.
    const anchor = appliedDockTarget?.anchorNode || appliedDockTarget?.actionToolbar ||
      appliedDockTarget?.targetContainer;
    if (
      anchor?.isConnected && isDockPlacementSynced(appliedDockTarget) &&
      (lastAppliedMountMode !== 'composer' || appliedDockTarget.kind === 'composer')
    ) {
      const rect = anchor.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) return;
    }
    const dock = resolveRuntimeDockTarget();
    if (!isDockPlacementSynced(dock)) {
      scheduleDockSync();
    } else {
      appliedDockTarget = dock;
      floating?.controller.reflow();
    }
  }
  function scheduleHostDomMutationCheck() {
    if (disposed) return;
    const rafFn =
      (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function'
        ? window.requestAnimationFrame.bind(window)
        : null) || (typeof requestAnimationFrame === 'function' ? requestAnimationFrame : null);
    if (rafFn) {
      if (hostDomRafId) return;
      hostDomRafId = rafFn(() => {
        hostDomRafId = 0;
        flushHostDomMutationCheck();
      });
      return;
    }
    if (hostDomMicrotaskPending) return;
    hostDomMicrotaskPending = true;
    queueMicrotask(() => {
      hostDomMicrotaskPending = false;
      flushHostDomMutationCheck();
    });
  }
  try {
    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(() => {
        if (floating) floating.controller.reflow();
        else updateResponsiveLayout();
      });
      if (document.body) resizeObserver.observe(document.body);
    }
    const syncObservedHostTheme = () => {
      syncWorkbenchThemeVars();
      syncPortalAppearance(telemetryStore.getState().telemetry?.settings);
    };
    if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
      try {
        colorSchemeMql = window.matchMedia('(prefers-color-scheme: dark)');
        if (colorSchemeMql) {
          onColorSchemeChange = syncObservedHostTheme;
          if (typeof colorSchemeMql.addEventListener === 'function') {
            colorSchemeMql.addEventListener('change', onColorSchemeChange);
          } else if (typeof colorSchemeMql.addListener === 'function') {
            colorSchemeMql.addListener(onColorSchemeChange);
          }
        }
      } catch {
        colorSchemeMql = null;
        onColorSchemeChange = null;
      }
    }
    if (typeof MutationObserver !== 'undefined') {
      themeObserver = new MutationObserver(syncObservedHostTheme);
      if (document.head) {
        themeObserver.observe(document.head, {
          childList: true,
          characterData: true,
          subtree: true,
        });
      }
      if (document.documentElement) {
        themeObserver.observe(document.documentElement, {
          attributes: true,
          attributeFilter: ['class', 'style', 'data-theme', 'data-color-mode', 'data-vscode-theme-kind'],
        });
      }
      if (document.body) {
        themeObserver.observe(document.body, {
          attributes: true,
          attributeFilter: ['class', 'style', 'data-theme', 'data-color-mode', 'data-vscode-theme-kind'],
        });
      }
    }
  } catch {
    // 忽略观察器初始化异常
  }

  document.addEventListener?.('mousedown', onDocMouseDown, true);
  document.addEventListener?.('focusin', onDocFocusIn);
  document.addEventListener?.('visibilitychange', onVisibilityChange);
  window.addEventListener?.('pointermove', onWindowPointerMove, { passive: true });
  window.addEventListener?.('blur', onWindowBlur);
  window.addEventListener?.('resize', onWindowResize);
  window.addEventListener?.('popstate', onPopState);
  navigator?.windowControlsOverlay?.addEventListener?.('geometrychange', onWindowResize);


  ensureWorkbenchThemeObserved();
  ensureCapsuleDocked();
  renderCapsuleTelemetry();
  const allowMultiCarryOver =
    telemetryStore.getState().telemetry?.settings?.showTopbarMultiSession !== false;
  if (lastAppliedMountMode !== 'floating' && carryOverMountMode !== 'floating') {
    if (carryOverPopoverOpen) {
      setPopoverOpen(true, { instant: true });
    } else if (carryOverMultiPinnedOpen && allowMultiCarryOver) {
      setMultiOpen(true, { pinned: true, instant: true });
    } else if (carryOverMultiHoverOpen && allowMultiCarryOver) {
      setMultiOpen(true, { pinned: false, instant: true });
    } else if (carryOverTooltipOpen) {
      setTooltipOpen(true, { instant: true });
    }
  }

  const handle = {
    bundleVersion,
    [WINDOW_OVERLAY_METHODS.ensureAlive]() {
      if (disposed) return false;
      return ensureCapsuleDocked();
    },
    [WINDOW_OVERLAY_METHODS.syncHostRoute]() {
      if (disposed) return false;
      syncHostRouteIfChanged();
      return true;
    },
    open() {
      setPopoverOpen(true);
    },
    close() {
      setPopoverOpen(false);
    },
    toggle() {
      setPopoverOpen(!popoverOpen);
    },
    openMulti(pinned = true) {
      setMultiOpen(true, { pinned: Boolean(pinned) });
    },
    closeMulti() {
      setMultiOpen(false);
    },
    isOpen: () => popoverOpen,
    isHoverOpen: () => tooltipOpen,
    isMultiOpen: () => multiOpen,
    isMultiHoverOpen: () => Boolean(multiOpen && !multiPinned),
    isMultiPinnedOpen: () => Boolean(multiOpen && multiPinned),
    getLayoutMode: () => layoutMode,
    [WINDOW_OVERLAY_METHODS.getDockKind]: () => String(capsuleHost.getAttribute('data-dock') || ''),
    [WINDOW_OVERLAY_METHODS.getMountMode]: () => lastAppliedMountMode,
    [WINDOW_OVERLAY_METHODS.dispose]() {
      if (disposed) return;
      disposed = true;
      if (hoverLeaveTimer) {
        clearTimeout(hoverLeaveTimer);
        hoverLeaveTimer = null;
      }
      if (multiLeaveTimer) {
        clearTimeout(multiLeaveTimer);
        multiLeaveTimer = null;
      }
      multiRunningWidget.refs.stopLiveTicker();
      if (dockRafId && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(dockRafId);
        dockRafId = 0;
      }
      if (popoverRepositionRafId && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(popoverRepositionRafId);
        popoverRepositionRafId = 0;
      }
      if (hostDomRafId) {
        const cancelRaf =
          (typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function'
            ? window.cancelAnimationFrame.bind(window)
            : null) || (typeof cancelAnimationFrame === 'function' ? cancelAnimationFrame : null);
        cancelRaf?.(hostDomRafId);
        hostDomRafId = 0;
      }
      unsubStore();
      unsubUiScope();
      unsubI18n();
      uiStore.setState({ monitorVisible: false }, { sync: true });
      try {
        resizeObserver?.disconnect();
      } catch {}
      try {
        popoverHeightObserver?.disconnect();
      } catch {}
      try {
        hostDomObserver?.disconnect();
      } catch {}
      try {
        themeObserver?.disconnect();
      } catch {}
      if (colorSchemeMql && onColorSchemeChange) {
        try {
          if (typeof colorSchemeMql.removeEventListener === 'function') {
            colorSchemeMql.removeEventListener('change', onColorSchemeChange);
          } else if (typeof colorSchemeMql.removeListener === 'function') {
            colorSchemeMql.removeListener(onColorSchemeChange);
          }
        } catch {}
      }
      colorSchemeMql = null;
      onColorSchemeChange = null;
      document.removeEventListener?.('mousedown', onDocMouseDown, true);
      offEscape();
      document.removeEventListener?.('focusin', onDocFocusIn);
      document.removeEventListener?.('visibilitychange', onVisibilityChange);
      window.removeEventListener?.('pointermove', onWindowPointerMove);
      window.removeEventListener?.('blur', onWindowBlur);
      window.removeEventListener?.('resize', onWindowResize);
      window.removeEventListener?.('popstate', onPopState);
      navigator?.windowControlsOverlay?.removeEventListener?.('geometrychange', onWindowResize);
      restorePatchedActionToolbar();
      try {
        multiRunningWidget.destroy();
      } catch {}
      try {
        hoverWidgetHost.destroy();
      } catch {}
      try {
        closeAllPortaledSelects();
      } catch {}
      try {
        appInstance?.destroy?.();
      } catch {}
      try {
        capsuleHost.remove();
      } catch {}
      try {
        portalHost.remove();
      } catch {}
      if (window[WINDOW_OVERLAY_KEY] === handle) {
        delete window[WINDOW_OVERLAY_KEY];
      }
    },
  };

  window[WINDOW_OVERLAY_KEY] = handle;
  return handle;
}
