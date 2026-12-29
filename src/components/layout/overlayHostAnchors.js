export const CAPSULE_HOST_ID = 'ag-usage-monitor-capsule';
export const PORTAL_HOST_ID = 'ag-usage-monitor-portal';

/**
 * 带迟滞区间（Hysteresis）的四阶段顶栏双胶囊响应式宽度计算，避免临界宽度反复跳动。
 * 当左侧多会话入口关闭（`showMulti === false`）时自动释放约 76px 预算给右侧指标胶囊；
 * 当槽位数超过 3 个（4..5 槽）时自动按槽位增量上浮 `wide` 阈值。
 *
 * @param {number} availWidth
 * @param {'wide'|'compact'|'minimal'|'ring-only'} currentMode
 * @param {{ showMulti?: boolean, hasUpdate?: boolean, slotCount?: number }} [options]
 * @returns {'wide'|'compact'|'minimal'|'ring-only'}
 */
export function computeCapsuleLayoutMode(availWidth, currentMode = 'wide', options = undefined) {
  if (availWidth == null || Number.isNaN(availWidth)) return 'wide';
  const showMulti = options?.showMulti !== false;
  const updateReserve = options?.hasUpdate ? 52 : 0;
  const slotCount = Number(options?.slotCount || 3);
  const extraSlotWidth = slotCount > 3 ? (slotCount - 3) * 58 : 0;
  const wideKeep = 256 + extraSlotWidth;
  const wideEnter = 272 + extraSlotWidth;
  const baseEffWidth = showMulti ? availWidth : availWidth + 76;
  const effWidth = baseEffWidth - updateReserve;
  if (currentMode === 'wide') {
    if (baseEffWidth < 78) return 'ring-only';
    if (effWidth < 196) return 'minimal';
    if (effWidth < wideKeep) return 'compact';
    return 'wide';
  }
  if (currentMode === 'compact') {
    if (effWidth >= wideEnter) return 'wide';
    if (baseEffWidth < 78) return 'ring-only';
    if (effWidth < 196) return 'minimal';
    return 'compact';
  }
  if (currentMode === 'minimal') {
    if (effWidth >= wideEnter) return 'wide';
    if (effWidth >= 212) return 'compact';
    if (baseEffWidth < 78) return 'ring-only';
    return 'minimal';
  }
  if (effWidth >= wideEnter) return 'wide';
  if (effWidth >= 212) return 'compact';
  if (baseEffWidth >= 92) return 'minimal';
  return 'ring-only';
}

const CAPSULE_EXCLUDED_CSS_SECTIONS = new Set([
  'src/styles/views-overview.css',
  'src/styles/views-consumption.css',
  'src/styles/views-tables.css',
  'src/styles/views-settings.css',
  'src/styles/controls.css',
]);

let sharedOverlayStyleSheetMemo = { rawCss: '', sheet: null };

function buildSlimCapsuleCss(fullCss) {
  if (!fullCss || !fullCss.includes('/* --- src/styles/')) return fullCss;
  return fullCss
    .split(/(?=\/\* --- src\/styles\/)/)
    .filter((block) => {
      const m = block.match(/^\/\* --- (src\/styles\/[^\s]+) --- \*\//);
      return !m || !CAPSULE_EXCLUDED_CSS_SECTIONS.has(m[1]);
    })
    .join('');
}

export function attachShadowStyles(shadowRoot, fullCss, { slimCapsule = false } = {}) {
  if (!shadowRoot) return;
  if (
    fullCss &&
    typeof CSSStyleSheet === 'function' &&
    Array.isArray(shadowRoot.adoptedStyleSheets)
  ) {
    try {
      if (sharedOverlayStyleSheetMemo.rawCss !== fullCss || !sharedOverlayStyleSheetMemo.sheet) {
        const sheet = new CSSStyleSheet();
        sheet.replaceSync(fullCss);
        sharedOverlayStyleSheetMemo = { rawCss: fullCss, sheet };
      }
      shadowRoot.adoptedStyleSheets = [sharedOverlayStyleSheetMemo.sheet];
      return;
    } catch {
      // 降级到传统 <style> 节点
    }
  }
  const styleEl = document.createElement('style');
  styleEl.textContent = slimCapsule ? buildSlimCapsuleCss(fullCss) : fullCss;
  shadowRoot.appendChild(styleEl);
}
