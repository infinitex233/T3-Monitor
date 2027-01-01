/**
 * @fileoverview View 3: Streamlined Preferences (single-page layout).
 * Consolidates essential appearance, display, and maintenance controls
 * without account/quota management clutter.
 */

import { defineComponent } from '../core/component.js';
import {applyBuild, manifest} from '../upgrade.js';
import {
  normalizeClientFontScale,
  normalizeClientModernUi,
  normalizeClientThemeAccent,
  normalizeClientUiTheme,
} from '../core/appearance.js';
import { h, patchAttr, patchClasses, patchText } from '../core/domPatch.js';
import { createSvgIcon } from '../icons/SvgIcon.js';
import { i18nStore, normalizeI18nLanguage, setI18nLanguage, t } from '../i18n/index.js';
import {
  normalizeClientModelDisplayMode,
  resetAllSettings,
  saveSettingsPatch,
  telemetryStore,
} from '../store/telemetryStore.js';
import { getVisibleMonitorView, uiStore } from '../store/uiStore.js';
import { ThemeColorPicker } from '../components/settings/ThemeColorPicker.js';
import { CustomSelect } from '../components/ui/CustomSelect.js';
import { CustomScrollbar } from '../components/ui/CustomScrollbar.js';
import { SegmentedControl } from '../components/ui/SegmentedControl.js';

function getLanguageOptions() {
  return [
    { value: 'auto', label: t('settings.gen.langAuto') },
    { value: 'zh-CN', label: t('settings.gen.langZh') },
    { value: 'en-US', label: t('settings.gen.langEn') },
  ];
}

function getUiThemeOptions() {
  return [
    { value: 'liquid_glass', label: t('settings.gen.uiThemeLiquidGlass') },
    { value: 'default', label: t('settings.gen.uiThemeDefault') },
  ];
}

function getFontScaleOptions() {
  return [
    { value: 'sm', label: t('settings.gen.fontSm') },
    { value: 'md', label: t('settings.gen.fontMd') },
    { value: 'lg', label: t('settings.gen.fontLg') },
    { value: 'xl', label: t('settings.gen.fontXl') },
  ];
}

function getStepModelDisplayOptions() {
  return [
    { value: 'short', label: t('settings.oth.modelShort') },
    { value: 'upstream', label: t('settings.oth.modelUpstream') },
  ];
}

export const SettingsView = defineComponent({
  name: 'SettingsView',
  setup({ onCleanup }) {
    let viewScrollbar = null;
    const refreshScroll = () => {
      if (viewScrollbar) {
        viewScrollbar.refresh();
      }
    };

    // --- 常规精简页状态与回调 ---
    let draftLanguage = 'auto';
    let draftUiTheme = 'liquid_glass';
    let draftThemeAccent = 'host';
    let draftFontScale = 'md';
    let draftModelDisplayMode = 'short';
    let latestSettings = null;
    let displayTimer = null;
    let displaySaveSeq = 0;
    let maintTimer = null;
    let updateStatus;
    let resetConfirmTimer = null;
    let resetConfirmArmed = false;
    let isResetting = false;

    const displayStatusText = h('span', {
      className: 'text-muted',
      style: 'font-size: var(--fs-md);',
      text: '',
    });
    const maintStatusText = h('span', {
      role: 'status',
      className: 'text-muted settings-panel-status',
      text: '',
    });

    function showDisplayFeedback(text, autoClearMs = 1500) {
      if (displayTimer) {
        clearTimeout(displayTimer);
        displayTimer = null;
      }
      patchText(displayStatusText, text);
      if (text && autoClearMs > 0) {
        displayTimer = setTimeout(() => {
          displayTimer = null;
          patchText(displayStatusText, '');
        }, autoClearMs);
      }
    }

    function showMaintFeedback(text, autoClearMs = 2500) {
      updateStatus=undefined;
      if (maintTimer) {
        clearTimeout(maintTimer);
        maintTimer = null;
      }
      patchText(maintStatusText, text);
      patchAttr(maintStatusText, 'title', text || null);
      if (text && autoClearMs > 0) {
        maintTimer = setTimeout(() => {
          maintTimer = null;
          patchText(maintStatusText, '');
          updateStatus=undefined;
          patchAttr(maintStatusText, 'title', null);
        }, autoClearMs);
      }
    }

    function showUpdateFeedback(key,ms) {
      showMaintFeedback(t('settings.gen.'+key),ms);
      updateStatus=key;
    }

    async function persistQuickPatch(patchObj) {
      const token = ++displaySaveSeq;
      showDisplayFeedback(t('settings.saving'), 0);
      try {
        await saveSettingsPatch(patchObj);
        if (token === displaySaveSeq) {
          showDisplayFeedback(t('settings.saved'), 1500);
        }
      } catch {
        if (latestSettings) renderGeneralSettings(latestSettings);
        if (token === displaySaveSeq) {
          showDisplayFeedback(t('settings.saveFailed'), 2500);
        }
      }
    }

    // Card 1: 外观与显示 (语言、界面风格、主题色、字号、模型名显示)
    const appearanceTitleEl = h('span', { text: t('settings.simple.appearanceTitle') });
    const langLabelEl = h('span', { className: 'form-label', text: t('settings.gen.language') });
    const uiThemeLabelEl = h('span', { className: 'form-label', text: t('settings.gen.uiTheme') });
    const accentLabelEl = h('span', { className: 'form-label', text: t('settings.gen.themeAccent') });
    const fontLabelEl = h('span', { className: 'form-label', text: t('settings.gen.fontScale') });
    const modelFormatLabelEl = h('span', { className: 'form-label', text: t('settings.oth.modelFormat') });

    const languageSwitch = SegmentedControl({
      ariaLabel: t('settings.gen.language'),
      modelValue: draftLanguage,
      options: getLanguageOptions(),
      onUpdateModelValue: (val) => {
        const nextLang = normalizeI18nLanguage(val);
        draftLanguage = nextLang;
        setI18nLanguage(nextLang);
        languageSwitch.setValue(nextLang);
        void persistQuickPatch({ language: nextLang });
      },
    });

    const uiThemeSwitch = SegmentedControl({
      ariaLabel: t('settings.gen.uiTheme'),
      modelValue: draftUiTheme,
      options: getUiThemeOptions(),
      onUpdateModelValue: (val) => {
        const nextTheme = normalizeClientUiTheme(val);
        draftUiTheme = nextTheme;
        uiThemeSwitch.setValue(nextTheme);
        refreshScroll();
        const patch =
          nextTheme === 'liquid_glass' &&
          latestSettings &&
          !normalizeClientModernUi(latestSettings.modernUi)
            ? { uiTheme: nextTheme, modernUi: true }
            : { uiTheme: nextTheme };
        void persistQuickPatch(patch);
      },
    });

    const themeColorPicker = ThemeColorPicker({
      modelValue: draftThemeAccent,
      onUpdateModelValue: (val) => {
        const nextAccent = normalizeClientThemeAccent(val);
        draftThemeAccent = nextAccent;
        themeColorPicker.refs.setValue(nextAccent);
        void persistQuickPatch({ themeAccent: nextAccent });
      },
    });

    const fontScaleSwitch = SegmentedControl({
      ariaLabel: t('settings.gen.fontScale'),
      modelValue: draftFontScale,
      options: getFontScaleOptions(),
      onUpdateModelValue: (val) => {
        const nextScale = normalizeClientFontScale(val);
        draftFontScale = nextScale;
        fontScaleSwitch.setValue(nextScale);
        refreshScroll();
        void persistQuickPatch({ fontScale: nextScale });
      },
    });

    const stepModelSelect = CustomSelect({
      modelValue: draftModelDisplayMode,
      icon: 'table',
      chevronStyle: 'dual',
      options: getStepModelDisplayOptions(),
      onUpdateModelValue: (val) => {
        const nextMode = normalizeClientModelDisplayMode(val);
        draftModelDisplayMode = nextMode;
        stepModelSelect.setValue(nextMode);
        void persistQuickPatch({
          modelDisplayMode: nextMode,
          showUpstreamModel: nextMode !== 'short',
        });
      },
    });

    const appearancePanel = h('section', { className: 'panel' }, [
      h('div', { className: 'panel-header' }, [
        h('span', { className: 'panel-title' }, [
          createSvgIcon('sliders', { size: 13 }),
          appearanceTitleEl,
        ]),
        displayStatusText,
      ]),
      h('div', { className: 'form-row' }, [langLabelEl, languageSwitch.el]),
      h('div', { className: 'form-row' }, [uiThemeLabelEl, uiThemeSwitch.el]),
      h('div', { className: 'form-row' }, [accentLabelEl, themeColorPicker.el]),
      h('div', { className: 'form-row' }, [fontLabelEl, fontScaleSwitch.el]),
      h('div', { className: 'form-row' }, [modelFormatLabelEl, stepModelSelect.el]),
    ]);

    // Card 2: local plugin version, manual update and reset.
    const maintTitleEl = h('span', { text: t('settings.simple.maintTitle') });
    const versionTagEl = h('span', { className: 'text-mono text-secondary', text: 'v'+manifest.version });
    const updateText = h('span', {text:t('settings.gen.checkUpdateBtn')});
    const updateBtn = h('button',{type:'button',className:'btn-secondary settings-update',onClick:updatePlugin},[
      createSvgIcon('arrow-down',{size:12}),updateText,
    ]);
    let installing=false, pendingUpdate;
    function renderUpdate() {
      const label=pendingUpdate ? (installing?'capsule.updating':'settings.gen.checkingBtn') : 'settings.gen.checkUpdateBtn';
      patchText(updateText,t(label));
      patchAttr(updateBtn,'disabled',!!pendingUpdate || isResetting);
      patchAttr(resetAllBtn,'disabled',!!pendingUpdate || isResetting);
    }
    function cancelUpdate() {
      pendingUpdate?.abort();
      pendingUpdate=undefined;
      installing=false;
      showMaintFeedback('');
      renderUpdate();
    }
    async function updatePlugin() {
      if (pendingUpdate || isResetting) return;
      disarmResetConfirm();
      const controller=pendingUpdate=new AbortController();
      renderUpdate();
      showUpdateFeedback('checkingMsg',0);
      async function request(action) {
        const response=await fetch('http://127.0.0.1:'+(manifest.monitorPort || 43187)+'/t3-monitor/update',{
          method:'POST',credentials:'omit',cache:'no-store',redirect:'error',referrerPolicy:'no-referrer',
          headers:{'X-Monitor-Action':action},
          signal:AbortSignal.any([controller.signal,AbortSignal.timeout(150000)]),
        });
        if (!response.ok) throw new Error();
        const result=await response.json();
        controller.signal.throwIfAborted();
        return result;
      }
      try {
        let result=await request('check');
        if (result.status==='available') {
          if (!/^[a-f0-9]{64}$/.test(result.id) || !/^\d+\.\d+\.\d+$/.test(result.version))
            return showUpdateFeedback('updateUnavailable',5000);
          installing=true;
          renderUpdate();
          showUpdateFeedback('downloadingMsg',0);
          result=await request('install-'+result.id);
        }
        if (result.status==='updateReady' ||
            (result.status==='upToDateMsg' && result.version && result.version!==manifest.version)) {
          try { await applyBuild(result.version,controller.signal); }
          catch { if (!controller.signal.aborted) showUpdateFeedback('updateReady',0); }
          return;
        }
        const allowed=['updateDirty','updateBranch','updateBusy','updateBuild','updatePackage','updateRollback','upToDateMsg'];
        showUpdateFeedback(allowed.includes(result.status)?result.status:'updateRetry',5000);
      } catch {
        if (!controller.signal.aborted) showUpdateFeedback('updateUnavailable',5000);
      } finally {
        if (pendingUpdate===controller) {
          installing=false;
          pendingUpdate=undefined;
          renderUpdate();
          refreshScroll();
        }
      }
    }

    const resetBtnText = h('span', { text: t('settings.oth.resetAllBtn') });
    function disarmResetConfirm() {
      resetConfirmArmed = false;
      if (resetConfirmTimer) {
        clearTimeout(resetConfirmTimer);
        resetConfirmTimer = null;
      }
      patchClasses(resetAllBtn, { 'btn-danger-confirm': false });
      if (!isResetting) {
        patchText(resetBtnText, t('settings.oth.resetAllBtn'));
      }
    }

    const resetAllBtn = h(
      'button',
      {
        type: 'button',
        className: 'btn-secondary',
        onClick: async () => {
          if (isResetting) return;
          if (!resetConfirmArmed) {
            resetConfirmArmed = true;
            patchClasses(resetAllBtn, { 'btn-danger-confirm': true });
            patchText(resetBtnText, t('settings.oth.resetConfirmBtn'));
            if (resetConfirmTimer) clearTimeout(resetConfirmTimer);
            resetConfirmTimer = setTimeout(() => {
              disarmResetConfirm();
            }, 3000);
            return;
          }
          disarmResetConfirm();
          isResetting = true;
          renderUpdate();
          patchAttr(resetAllBtn, 'disabled', true);
          patchText(resetBtnText, t('settings.oth.resettingBtn'));
          showMaintFeedback(t('settings.oth.resettingBtn'), 0);
          try {
            const res = await resetAllSettings();
            setI18nLanguage(res?.settings?.language || 'auto');
            showMaintFeedback(t('settings.oth.resetAllDone'), 2800);
          } catch {
            showMaintFeedback(t('settings.saveFailed'), 2800);
          } finally {
            isResetting = false;
            renderUpdate();
            patchAttr(resetAllBtn, 'disabled', false);
            patchText(resetBtnText, t('settings.oth.resetAllBtn'));
          }
        },
      },
      [resetBtnText]
    );

    const maintPanel = h('section', { className: 'panel' }, [
      h('div', { className: 'panel-header settings-panel-header' }, [
        h('span', { className: 'panel-title' }, [
          createSvgIcon('bolt', { size: 13 }),
          maintTitleEl,
        ]),
        maintStatusText,
      ]),
      h('div', { className: 'form-row settings-maintenance' }, [
        h('span', { className: 'settings-version-badge',title:'T3 Monitor v'+manifest.version }, [
          h('img', {
            className: 'settings-version-logo',
            src: new URL('../icons/t3-monitor-icon.png', import.meta.url).href,
            width: 18, height: 18, alt: '', draggable: 'false',
          }),
          h('span',{className:'settings-product-name',text:'T3 Monitor'}),versionTagEl,
        ]),
        h('div', { className: 'settings-compact-actions' }, [
          updateBtn,
          resetAllBtn,
        ]),
      ]),
    ]);

    const generalPane = h('div', { className: 'settings-tab-stack' }, [
      appearancePanel,
      maintPanel,
    ]);

    function renderGeneralSettings(settings) {
      if (!settings) return;
      latestSettings = settings;
      draftLanguage = normalizeI18nLanguage(settings.language);
      draftUiTheme = normalizeClientModernUi(settings.modernUi)
        ? normalizeClientUiTheme(settings.uiTheme)
        : 'default';
      draftThemeAccent = normalizeClientThemeAccent(settings.themeAccent);
      draftFontScale = normalizeClientFontScale(settings.fontScale);
      draftModelDisplayMode = normalizeClientModelDisplayMode(
        settings.modelDisplayMode,
        settings.showUpstreamModel
      );
      languageSwitch.setProps({
        modelValue: draftLanguage,
        options: getLanguageOptions(),
      });
      uiThemeSwitch.setProps({
        modelValue: draftUiTheme,
        options: getUiThemeOptions(),
      });
      themeColorPicker.refs.setValue(draftThemeAccent);
      fontScaleSwitch.setProps({
        modelValue: draftFontScale,
        options: getFontScaleOptions(),
      });
      stepModelSelect.setProps({
        modelValue: draftModelDisplayMode,
        options: getStepModelDisplayOptions(),
      });
    }

    function refreshGeneralLabels() {
      patchText(appearanceTitleEl, t('settings.simple.appearanceTitle'));
      patchText(langLabelEl, t('settings.gen.language'));
      patchText(uiThemeLabelEl, t('settings.gen.uiTheme'));
      patchText(accentLabelEl, t('settings.gen.themeAccent'));
      patchText(fontLabelEl, t('settings.gen.fontScale'));
      patchText(modelFormatLabelEl, t('settings.oth.modelFormat'));
      patchText(maintTitleEl, t('settings.simple.maintTitle'));
      if (updateStatus) {
        const text=t('settings.gen.'+updateStatus);
        patchText(maintStatusText,text);
        patchAttr(maintStatusText,'title',text);
      }
      renderUpdate();
      if (!isResetting) {
        patchText(
          resetBtnText,
          resetConfirmArmed ? t('settings.oth.resetConfirmBtn') : t('settings.oth.resetAllBtn')
        );
      }
      languageSwitch.setProps({
        modelValue: draftLanguage,
        options: getLanguageOptions(),
      });
      uiThemeSwitch.setProps({
        modelValue: draftUiTheme,
        options: getUiThemeOptions(),
      });
      themeColorPicker.refs.refreshLabels();
      fontScaleSwitch.setProps({
        modelValue: draftFontScale,
        options: getFontScaleOptions(),
      });
      stepModelSelect.setProps({
        modelValue: draftModelDisplayMode,
        options: getStepModelDisplayOptions(),
      });
    }

    viewScrollbar = CustomScrollbar({
      contentEl: generalPane,
      className: 'view-pane',
    });

    const rootEl = h('div', { className: 'settings-view-root' }, [viewScrollbar.el]);

    function syncActiveTab() {
      const ui = uiStore.getState();
      if (getVisibleMonitorView(ui) !== 'settings') return;
      const telemetry = telemetryStore.getState().telemetry;
      if (telemetry?.settings) renderGeneralSettings(telemetry.settings);
      refreshScroll();
    }

    syncActiveTab();

    const unsubTelemetry = telemetryStore.subscribe(
      (st) => ({
        settings: st.telemetry?.settings,
        cloudStatus: st.telemetry?.cloudStatus,
        windowBridge: st.telemetry?.windowBridge,
      }),
      syncActiveTab
    );

    const unsubRoute=telemetryStore.subscribe(st=>st.hostRouteConversationId,cancelUpdate,{immediate:false});
    const unsubUi = uiStore.subscribe(
      (st) => getVisibleMonitorView(st),
      syncActiveTab
    );

    const unsubI18n = i18nStore.subscribe(
      (st) => st.locale,
      () => {
        refreshGeneralLabels();
        refreshScroll();
      }
    );

    onCleanup(() => {
      pendingUpdate?.abort();
      unsubRoute();
      if (displayTimer) clearTimeout(displayTimer);
      if (maintTimer) clearTimeout(maintTimer);
      if (resetConfirmTimer) clearTimeout(resetConfirmTimer);
      unsubTelemetry();
      unsubUi();
      unsubI18n();
      languageSwitch.destroy();
      uiThemeSwitch.destroy();
      themeColorPicker.destroy();
      fontScaleSwitch.destroy();
      stepModelSelect.destroy();
      viewScrollbar.destroy();
    });

    return {
      el: rootEl,
      refs: {
        viewScrollbar,
        languageSwitch,
        uiThemeSwitch,
        themeColorPicker,
        fontScaleSwitch,
        stepModelSelect,
        resetAllBtn,
      },
    };
  },
});
