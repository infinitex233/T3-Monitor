import { t } from '../i18n/index.js';
import { showUiToast } from '../store/uiStore.js';
import { copyPlainTextToClipboard } from './stepInspector.js';
function getPickerTypesForFilename(filename, mimeType) {
  const lower = String(filename || '').toLowerCase();
  if (lower.endsWith('.xlsx') || String(mimeType || '').includes('spreadsheetml')) {
    return [
      {
        description: 'Excel Workbook',
        accept: {
          'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': ['.xlsx'],
        },
      },
    ];
  }
  if (lower.endsWith('.csv') || String(mimeType || '').includes('csv')) {
    return [{ description: 'CSV', accept: { 'text/csv': ['.csv'] } }];
  }
  if (lower.endsWith('.md') || String(mimeType || '').includes('markdown')) {
    return [{ description: 'Markdown', accept: { 'text/markdown': ['.md'] } }];
  }
  return [{ description: 'JSON', accept: { 'application/json': ['.json'] } }];
}
function triggerBlobDownload(filename, content, mimeType) {
  if (typeof document === 'undefined' || typeof Blob === 'undefined' || typeof URL === 'undefined') {
    return false;
  }
  try {
    const blob = content instanceof Blob ? content : new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = String(filename || 'export.txt');
    link.style.display = 'none';
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return true;
  } catch {
    return false;
  }
}

/**
 * 统一二进制文件导出入口（用于原生 `.xlsx` Excel 工作簿）。
 *
 * @param {string} filename
 * @param {Uint8Array} bytes
 * @param {string} [mimeType='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet']
 * @returns {Promise<{ ok: boolean, mode: 'local' | 'picker' | 'browser' | 'cancelled' | 'failed', filePath?: string, fileName?: string }>}
 */
export async function exportBinaryFileWithFeedback(
  filename,
  bytes,
  mimeType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
) {
  const safeName = String(filename || 'export.xlsx');
  if (!(bytes instanceof Uint8Array) || bytes.length === 0) {
    showUiToast({ message: t('export.failed'), tone: 'warn', durationMs: 3600 });
    return { ok: false, mode: 'failed' };
  }
  if (typeof window !== 'undefined' && typeof window.showSaveFilePicker === 'function') {
    try {
      const handle = await window.showSaveFilePicker({
        suggestedName: safeName,
        types: getPickerTypesForFilename(safeName, mimeType),
      });
      const writable = await handle.createWritable();
      await writable.write(bytes);
      await writable.close();
      const pickedName = handle.name || safeName;
      showUiToast({
        message: t('export.savedPicked', { file: pickedName }),
        tone: 'ok',
        durationMs: 4200,
      });
      return { ok: true, mode: 'picker', fileName: pickedName };
    } catch (err) {
      if (err && err.name === 'AbortError') {
        return { ok: false, mode: 'cancelled' };
      }
    }
  }

  const ok = triggerBlobDownload(safeName, bytes, mimeType);
  if (ok) {
    showUiToast({
      message: t('export.savedBrowser', { file: safeName }),
      detail: t('export.savedBrowserHint'),
      tone: 'info',
      durationMs: 5000,
    });
    return { ok: true, mode: 'browser', fileName: safeName };
  }

  showUiToast({
    message: t('export.failed'),
    tone: 'warn',
    durationMs: 3600,
  });
  return { ok: false, mode: 'failed' };
}

/**
 * 复制文本到剪贴板并弹出轻量提示条。
 *
 * @param {string} text
 * @param {string} successMessage
 * @returns {Promise<boolean>}
 */
export async function copyTextWithFeedback(text, successMessage) {
  const ok = await copyPlainTextToClipboard(text);
  if (ok) {
    showUiToast({
      message: successMessage || t('export.copied'),
      tone: 'ok',
      durationMs: 2400,
    });
  } else {
    showUiToast({
      message: t('export.copyFailed'),
      tone: 'warn',
      durationMs: 3200,
    });
  }
  return ok;
}
