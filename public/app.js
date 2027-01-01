import { transferValidation, normalizeAmount, formatAmountEntry, isAmountDraft, isAmountPaste } from './transfer-validation.js';
import { contactKey, normalizeDigits, wordPrefixMatch } from './contact-name.js';
import { setupSolarCalendar } from './solar-calendar.js';
import { createBackup, telegramDownloadBridge } from './backup.js';
import { dailyReceipts, tomanAmount, millionTomanAmount, dailyReceiptExpression } from './daily-receipts.js';
import { setupSmartKeyboard } from './smart-keyboard.js';
import { setupSectionGuide } from './section-guide.js';

const $ = selector => document.querySelector(selector);
const number = new Intl.NumberFormat('fa-IR');
const ungroupedNumber = new Intl.NumberFormat('fa-IR', { useGrouping: false });
const timeZone = 'Asia/Tehran';
const time = new Intl.DateTimeFormat('fa-IR', { timeStyle: 'short', timeZone });
const dayKey = new Intl.DateTimeFormat('en-CA', { dateStyle: 'short', timeZone });
const dayLabel = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', timeZone });
const fullDate = new Intl.DateTimeFormat('en-GB', { dateStyle: 'long', timeZone });
const weekday = new Intl.DateTimeFormat('fa-IR', { weekday: 'long', timeZone });
const solarDate = new Intl.DateTimeFormat('fa-IR', {
  calendar: 'persian', year: 'numeric', month: '2-digit', day: '2-digit', timeZone,
});
const unit = 1000000000n;
const isWindows = /Windows/i.test(navigator.userAgentData?.platform ?? '') || /Windows/i.test(navigator.userAgent) || /^Win/i.test(navigator.platform ?? '');
const useAmountKeypad = !isWindows && (navigator.userAgentData?.mobile === true
  || /Android|iPhone|iPad|iPod/i.test(navigator.userAgent)
  || matchMedia('(any-pointer: coarse)').matches
  || (navigator.maxTouchPoints > 0 && Math.min(screen.width, screen.height) <= 680));
const desktopKeyboard = !useAmountKeypad || (matchMedia('(pointer: fine)').matches
  && !/Android|iPhone|iPad|iPod/i.test(navigator.userAgent)
  && !(/Macintosh/i.test(navigator.userAgent) && navigator.maxTouchPoints > 1));
let transfers = [];
let dailyTransfers = [];
let reportTransfers = [];
let shownDay = '';
let dailySelectedDay = '';
let checklistSelectedDay = '';
let checklistShownDay = '';
let dailyChecklistSequence = 0;
let dailyChecklistSaving = false;
let dailyChecklistEntries = null;
let contacts = [];
let users = [];
let selected = null;
const ledgerFilters = new Set();
const ledgerPageSize = 150;
let ledgerVisibleLimit = ledgerPageSize;
const ledgerRowSignatures = new WeakMap();
let editing = null;
let editingReceipt = null;
let deleting = null;
let receiptSelectionTransfer = null;
const receiptSelectionIds = new Set();
let menuRow = null;
let press = null;
let suppressClickUntil = 0;
let messageTimer;
let sessionGeneration = 0;
let workspaceUser = null;
let workspacePath = null;
let navigation = null;
let detailRefreshSequence = 0;
let liveSource = null;
let liveConnected = false;
let liveTimer;
let liveRefresh = null;
let liveBusy = 0;
let liveInteractionVersion = 0;
let liveDraftWarning = null;
let liveReset = false;
let liveChecklist = null;
const liveTransfers = new Map();
const liveKinds = new Set();

const workspace = $('#workspace');
let smartKeyboard;
let sectionGuide;
let trashPage = 0, trashSequence = 0;
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
// Page changes from a touch screen should not place a focus ring around the new page.
let touchNavigation = matchMedia('(pointer: coarse)').matches;
document.addEventListener('pointerdown', event => {
  touchNavigation = event.pointerType === 'touch' || event.pointerType === 'pen';
}, { capture: true });
document.addEventListener('keydown', () => { touchNavigation = false; }, { capture: true });
// iOS Safari can ignore the viewport's zoom limits. Block only multi-touch
// zoom gestures; leave single-finger scrolling, taps and form editing intact.
if (/iPhone|iPad|iPod/i.test(navigator.userAgent)
    || (/Macintosh/i.test(navigator.userAgent) && navigator.maxTouchPoints > 1)) {
  const preventZoom = event => { if (event.cancelable) event.preventDefault(); };
  for (const type of ['gesturestart', 'gesturechange']) {
    document.addEventListener(type, preventZoom, { passive: false, capture: true });
  }
  const preventPinch = event => {
    if (event.touches.length > 1) preventZoom(event);
  };
  for (const type of ['touchstart', 'touchmove']) {
    document.addEventListener(type, preventPinch, { passive: false, capture: true });
  }
}
const tapAnimations = new WeakMap();
const screens = [...workspace.querySelectorAll(':scope > main')];
const routes = new Map([
  ['/', 'ledger'],
  ['/shops', 'shops'],
  ['/reports', 'daily'],
  ['/list', 'checklist'],
  ['/backup', 'backup'],
  ['/section-5', 'reports'],
  ['/section-5/day', 'report-day'],
  ['/follow-ups', 'followups'],
  ['/changes', 'changes'],
  ['/settings', 'settings'],
  ['/trash', 'trash'],
  ['/settings/appearance', 'appearance-settings'],
  ['/settings/system-backup', 'system-backup'],
  ['/users', 'users'],
  ['/contacts', 'contacts'],
  ['/settings/app-order', 'app-order'],
]);
const superadminPages = new Set(['/shops', '/settings', '/settings/appearance', '/settings/system-backup']);

function canOpenWorkspacePage(path) {
  if (workspaceUser?.role === 'superadmin') return superadminPages.has(path);
  if (path === '/settings/system-backup' || path === '/trash') return workspaceUser?.role === 'admin';
  return routes.has(path) && path !== '/shops';
}
const resultBackLabels = new Map([
  ['/', 'بازگشت به حواله‌ها'],
  ['/reports', 'بازگشت به جمع روز'],
  ['/backup', 'بازگشت به نتایج جست‌وجو'],
  ['/section-5', 'بازگشت به گزارش'],
  ['/section-5/day', 'بازگشت به گزارش روز'],
  ['/follow-ups', 'بازگشت به پیگیری‌ها'],
  ['/changes', 'بازگشت به آخرین تغییرات'],
]);

function resultBackPath() {
  return history.state?.resultPath ?? (history.state?.fromBackup ? '/backup' : null);
}

function pushWorkspaceEntry(url, resultPosition = null) {
  history.replaceState({ ...history.state, scrollY: window.scrollY, resultPosition }, '');
  const state = resultPosition ? { resultPath: workspacePath } : {};
  if (workspacePath === '/section-5' && url.pathname === '/section-5/day') state.reportDayFromList = true;
  history.pushState(state, '', url);
}

function money(value, grouped = false) {
  const amount = BigInt(value);
  const absolute = amount < 0n ? -amount : amount;
  const fraction = String(absolute % unit).padStart(9, '0').replace(/0+$/, '');
  return (amount < 0n ? '−' : '') + (grouped ? number : ungroupedNumber).format(absolute / unit)
    + (fraction ? '.' + fraction.padEnd(3, '0').replace(/\d/g, digit => number.format(Number(digit))) : '');
}

function notify(message) {
  const bar = $('#status');
  bar.textContent = message;
  bar.hidden = false;
  clearTimeout(messageTimer);
  messageTimer = setTimeout(() => { bar.hidden = true; }, 5500);
}

async function api(path, data, method = 'POST', signal) {
  liveBusy++;
  try { return await apiRequest(path, data, method, signal); }
  finally { liveBusy--; scheduleLiveUpdates(); }
}

async function apiRequest(path, data, method = 'POST', signal) {
  const generation = sessionGeneration;
  const options = data === undefined ? {} : data instanceof FormData
    ? { method, body: data }
    : { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) };
  let response, result;
  const controller = new AbortController();
  const relayAbort = () => controller.abort(signal.reason);
  if (signal?.aborted) relayAbort();
  else signal?.addEventListener('abort', relayAbort, { once: true });
  const slowOperation = data instanceof FormData || /backup\/(?:export|restore|import|download)$/.test(path);
  const deadline = setTimeout(() => controller.abort(), slowOperation ? 180000 : options.method && options.method !== 'GET' ? 45000 : 25000);
  try {
    response = await fetch('/api/' + path, { ...options, signal: controller.signal });
    result = await response.json();
  } catch (issue) {
    signal?.throwIfAborted();
    if (generation !== sessionGeneration) throw new DOMException('Session changed', 'AbortError');
    const message = options.method && options.method !== 'GET'
      ? 'پاسخ سرور دریافت نشد؛ قبل از تلاش دوباره، بررسی کنید که تغییر ثبت نشده باشد.'
      : 'دریافت اطلاعات از سرور ناموفق بود. اتصال اینترنت را بررسی کنید.';
    throw Object.assign(new Error(message), { status: response?.status, cause: issue });
  } finally {
    clearTimeout(deadline);
    signal?.removeEventListener('abort', relayAbort);
  }
  signal?.throwIfAborted();
  if (generation !== sessionGeneration) throw new DOMException('Session changed', 'AbortError');
  if (!response.ok) {
    if (response.status === 401 && path !== 'login') showLogin();
    throw Object.assign(new Error(result.error), { status: response.status });
  }
  return result;
}

const getPageData = (path, signal) => api(path, undefined, 'GET', signal);

function node(tag, text, className) {
  const element = document.createElement(tag);
  if (text !== undefined) element.textContent = text;
  if (className) element.className = className;
  return element;
}

function setupAmountFormatting(input, strict = false) {
  let previous = { value: input.value, caret: input.value.length };
  let controlledEdit = false;
  function refreshControlledEdit() {
    controlledEdit = true;
    try { input.dispatchEvent(new Event('input', { bubbles: true })); }
    finally { controlledEdit = false; }
  }
  function remember() {
    if (isAmountDraft(input.value)) previous = { value: input.value, caret: input.selectionStart ?? input.value.length };
  }
  if (strict) {
    input.addEventListener('focus', remember);
    input.addEventListener('compositionend', () => input.dispatchEvent(new Event('input', { bubbles: true })));
  }
  input.addEventListener('input', event => {
    if (event.isComposing) return;
    const ordinaryEdit = event.inputType === 'insertText' || event.inputType?.startsWith('delete');
    const invalidInsertedText = event.inputType === 'insertText' && event.data != null && !/^[0-9۰-۹٠-٩.٫]*$/.test(event.data);
    if (strict && (!isAmountDraft(input.value) || invalidInsertedText
        || (!controlledEdit && !ordinaryEdit && /[,٬]/.test(input.value) && !isAmountPaste(input.value)))) {
      input.value = previous.value;
      input.setSelectionRange(previous.caret, previous.caret);
      return;
    }
    if (event.inputType === 'insertFromPaste' && /[,٬]/.test(input.value)
        && /,/.test(normalizeAmount(input.value))) return;
    const formatted = formatAmountEntry(input.value, input.selectionStart ?? input.value.length);
    if (formatted.value !== input.value) {
      input.value = formatted.value;
      input.setSelectionRange(formatted.caret, formatted.caret);
    }
    if (strict) remember();
  });
  input.addEventListener('paste', event => {
    const pasted = event.clipboardData?.getData('text') ?? '';
    if (strict) {
      event.preventDefault();
      remember();
      // Reject the entire invalid paste rather than silently changing money.
      const raw = pasted.trim().replace(/[,٬]/g, '');
      const start = input.selectionStart ?? input.value.length, end = input.selectionEnd ?? start;
      if (!isAmountPaste(pasted) || !isAmountDraft(input.value.slice(0, start) + raw + input.value.slice(end))) {
        notify('مبلغ نامعتبر است؛ فقط عدد و در صورت نیاز نقطه وارد کنید.');
        return;
      }
      input.setRangeText(raw, start, end, 'end');
      refreshControlledEdit();
      return;
    }
    if (/[,٬]/.test(pasted) && /,/.test(normalizeAmount(pasted))) {
      event.preventDefault();
      notify('جداکننده‌های مبلغ نامعتبر است؛ اعشار را با نقطه وارد کنید.');
    }
  });
  if (strict) input.addEventListener('drop', event => {
    const dropped = event.dataTransfer?.getData('text') ?? '';
    if (!isAmountPaste(dropped) || dropped !== dropped.trim()) event.preventDefault();
  });
  input.addEventListener('beforeinput', event => {
    if (strict) {
      remember();
      if (event.inputType?.startsWith('insert') && event.data !== null && event.data !== undefined) {
        const start = input.selectionStart ?? input.value.length, end = input.selectionEnd ?? start;
        const data = event.data;
        const valid = event.inputType === 'insertFromDrop' || event.inputType === 'insertFromPaste'
          ? isAmountPaste(data) : /^[0-9۰-۹٠-٩.٫]*$/.test(data);
        if (!valid || !isAmountDraft(input.value.slice(0, start) + data + input.value.slice(end))) {
          event.preventDefault();
          return;
        }
      }
    }
    if (event.inputType === 'insertText' && /^[,٬]$/.test(event.data ?? '')) {
      event.preventDefault();
      return;
    }
    const start = input.selectionStart, end = input.selectionEnd;
    if (start !== end || start === null) return;
    if (event.inputType === 'deleteContentBackward' && /[,٬]/.test(input.value[start - 1] ?? '')) {
      event.preventDefault();
      input.setRangeText('', Math.max(0, start - 2), start, 'end');
      refreshControlledEdit();
    } else if (event.inputType === 'deleteContentForward' && /[,٬]/.test(input.value[start] ?? '')) {
      event.preventDefault();
      input.setRangeText('', start, start + 2, 'end');
      refreshControlledEdit();
    }
  });
}

function setupAmountKeypad(input) {
  if (!useAmountKeypad) return;
  const entry = input.closest('.amount-entry');
  const form = input.form;
  const submit = form.querySelector('button[type="submit"], button:not([type])');
  const receiptSubmit = form.classList.contains('receipt-form') ? submit : null;
  const keypad = node('div', undefined, 'amount-keypad');
  keypad.hidden = true;
  keypad.setAttribute('role', 'group');
  keypad.setAttribute('aria-label', 'صفحه‌کلید مبلغ');
  input.inputMode = 'none';
  // The keypad updates the field without invoking the browser's saved form entries.
  input.readOnly = true;

  function showKeypad() {
    if (!keypad.hidden) return;
    keypad.hidden = false;
    if (receiptSubmit) {
      if (receiptSubmit.parentElement !== keypad) keypad.append(receiptSubmit);
      scheduleReceiptRegistrationReveal();
    }
  }

  function hideKeypad() {
    keypad.hidden = true;
    if (receiptSubmit?.parentElement === keypad) entry.after(receiptSubmit);
  }

  function closeKeypad() {
    if (entry.contains(document.activeElement)) document.activeElement.blur();
    hideKeypad();
  }

  function enterKey(key) {
    if (key === 'done') {
      closeKeypad();
      return;
    }

    const { value, selectionStart, selectionEnd } = input;
    let start = selectionStart ?? value.length;
    let end = selectionEnd ?? start;
    let text = key;
    if (key === 'delete') {
      if (start === end) start = Math.max(0, start - (/[,٬]/.test(value[start - 1] ?? '') ? 2 : 1));
      text = '';
    } else if (key === 'delete-forward') {
      if (start === end) end = Math.min(value.length, end + (/[,٬]/.test(value[end] ?? '') ? 2 : 1));
      text = '';
    } else if (key === '.') {
      if (/[.٫]/.test(value.slice(0, start) + value.slice(end))) return;
      if (start === 0) text = '۰.';
    }
    if (value.length - (end - start) + text.length > input.maxLength) return;
    input.setRangeText(text, start, end, 'end');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }

  let pressedTouch = null;
  // The same touch path serves digits and the submit button. Prevent the
  // synthetic click from entering a digit or submitting the receipt twice.
  function bindKeypadTouch(button, action, onClick, enabled = () => true) {
    let touchClickUntil = 0;
    button.addEventListener('touchstart', event => {
      if (!enabled() || button.disabled || event.touches.length !== 1 || !event.cancelable) return;
      event.preventDefault();
      const touch = event.changedTouches[0];
      pressedTouch = { button, id: touch.identifier, x: touch.clientX, y: touch.clientY };
    }, { passive: false });
    button.addEventListener('touchend', event => {
      if (pressedTouch?.button !== button) return;
      const touch = Array.from(event.changedTouches).find(item => item.identifier === pressedTouch.id);
      if (!touch) return;
      const { x, y } = pressedTouch;
      pressedTouch = null;
      if (event.cancelable) event.preventDefault();
      touchClickUntil = performance.now() + 700;
      // The viewport may shift during keyboard dismissal; compare the actual
      // finger movement instead of the button's new screen coordinates.
      if (button.disabled || Math.hypot(touch.clientX - x, touch.clientY - y) > 20) return;
      action();
    }, { passive: false });
    button.addEventListener('touchcancel', () => {
      if (pressedTouch?.button === button) pressedTouch = null;
    });
    button.addEventListener('click', event => {
      if (event.detail > 0 && performance.now() < touchClickUntil) {
        event.preventDefault();
        return;
      }
      onClick?.();
    });
  }

  const keys = ['۷', '۸', '۹', 'delete', '۴', '۵', '۶', '۱', '۲', '۳', '.', '۰'];
  if (!receiptSubmit) keys.push('done');
  for (const key of keys) {
    const label = key === 'delete' ? '⌫' : key === 'done' ? 'انجام' : key;
    const button = node('button', label, key === 'done' ? 'primary' : undefined);
    button.type = 'button';
    if (key === '۰') button.classList.add('amount-keypad-zero');
    if (key === 'delete') button.setAttribute('aria-label', 'حذف رقم');
    if (key === '.') button.setAttribute('aria-label', 'نقطه');
    const action = () => {
      if (key !== 'done' && document.activeElement !== input) {
        input.focus({ preventScroll: true });
        showKeypad();
      }
      enterKey(key);
    };
    bindKeypadTouch(button, action, action);
    keypad.append(button);
  }
  if (receiptSubmit) {
    bindKeypadTouch(receiptSubmit, () => form.requestSubmit(receiptSubmit), undefined,
      () => !keypad.hidden || document.activeElement === form.elements.trackingCode);
  }
  keypad.addEventListener('pointerdown', event => event.preventDefault());
  keypad.addEventListener('mousedown', event => event.preventDefault());
  input.addEventListener('keydown', event => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.isComposing) return;
    let key = event.key;
    if (key === 'Backspace') key = 'delete';
    else if (key === 'Delete') key = 'delete-forward';
    else if (key === '٫') key = '.';
    else if (!/^[0-9۰-۹٠-٩.]$/.test(key)) return;
    event.preventDefault();
    enterKey(key);
  });
  submit?.addEventListener('pointerdown', event => {
    const active = document.activeElement;
    if ((!keypad.hidden && active === input) || (receiptSubmit && active === form.elements.trackingCode)) {
      event.preventDefault();
    }
  });
  if (receiptSubmit) receiptSubmit.addEventListener('mousedown', event => {
    if (!keypad.hidden || document.activeElement === form.elements.trackingCode) event.preventDefault();
  });
  entry.append(keypad);
  input.addEventListener('focus', showKeypad);
  input.addEventListener('click', showKeypad);
  entry.addEventListener('focusout', event => {
    if (pressedTouch) return;
    if (!entry.contains(event.relatedTarget) || (receiptSubmit && event.relatedTarget === form.elements.trackingCode)) {
      hideKeypad();
    }
  });
  entry.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || keypad.hidden) return;
    event.preventDefault();
    closeKeypad();
  });
  form.closest('dialog')?.addEventListener('close', closeKeypad);
}

function bindForm(form, save, refresh) {
  const error = node('p', '', 'form-error');
  error.setAttribute('role', 'alert');
  error.hidden = true;
  form.append(error);
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const button = form.querySelector('button[type="submit"], button:not([type])');
    if (button.disabled) return;
    button.disabled = true;
    error.hidden = true;
    try {
      const values = Object.fromEntries(new FormData(form));
      if (Object.hasOwn(values, 'amount')) values.amount = normalizeAmount(values.amount);
      const result = await save(values);
      form.reset();
      form.closest('dialog')?.close();
      if (refresh) await refresh(result).catch(issue => notify(issue.message));
    } catch (issue) {
      error.textContent = issue.message;
      error.hidden = false;
    } finally {
      button.disabled = false;
    }
  });
  form.closest('dialog')?.addEventListener('close', () => { error.hidden = true; });
}

function showLogin() {
  sectionGuide?.reset();
  stopLiveSync();
  sessionGeneration++;
  navigation?.abort();
  navigation = null;
  workspaceUser = null;
  workspacePath = null;
  $('#chat-launch').hidden = true;
  $('#changes-list').replaceChildren();
  trashSequence++; trashPage = 0;
  $('#trash-list').replaceChildren();
  reportCalendar.clear($('#backup'));
  backup.reset();
  for (const suggestions of backupPartySuggestions) suggestions.close();
  for (const suggestions of dailyPartySuggestions) suggestions.close();
  for (const input of dailySearchFields) delete input.dataset.selectedContact;
  closeTransferActions();
  for (const dialog of document.querySelectorAll('dialog[open]')) dialog.close();
  $('#workspace').hidden = true;
  $('#login').hidden = false;
  $('#login-form').querySelector('input').focus();
  transfers = [];
  resetReceiptSelection();
  ledgerFilters.clear();
  ledgerVisibleLimit = ledgerPageSize;
  $('#ledger-filter').open = false;
  dailyTransfers = [];
  reportTransfers = [];
  shownDay = '';
  dailySelectedDay = '';
  checklistSelectedDay = '';
  checklistShownDay = '';
  dailyChecklistSequence++;
  dailyChecklistSaving = false;
  dailyChecklistEntries = null;
  $('#daily-checklist-list').replaceChildren();
  $('#daily-checklist-count').textContent = '';
  $('#daily-checklist-status').hidden = true;
  $('#daily-back-today').hidden = true;
  contacts = [];
  users = [];
  selected = null;
  $('#transfers').replaceChildren();
  $('#followups-list').replaceChildren();
  $('#daily-results').replaceChildren();
  $('#report-days').replaceChildren();
  $('#report-day-results').replaceChildren();
  $('#report-day-date').replaceChildren();
  $('#report-day-count').textContent = '';
  $('#report-day-empty').hidden = true;
  $('#daily-search-form').reset();
  $('#system-backup-export-form').reset();
  $('#system-backup-restore-form').reset();
  $('#system-backup-download').hidden = true;
  $('#conversation').replaceChildren();
  $('#user-list').replaceChildren();
  $('#shop-list').replaceChildren();
  $('#user-search').value = '';
  $('#users-empty').hidden = true;
  $('#contact-list').replaceChildren();
  $('#picker-list').replaceChildren();
  $('#contact-search').value = '';
}

async function showWorkspace(user) {
  workspaceUser = user;
  workspacePath = null;
  const admin = user.role === 'admin';
  const superadmin = user.role === 'superadmin';
  $('#shop-nav-links').hidden = superadmin;
  $('#superadmin-nav-links').hidden = !superadmin;
  $('.nav-brand').href = superadmin ? '/shops' : '/';
  $('#shop-settings-actions').hidden = superadmin;
  $('#superadmin-settings-actions').hidden = !superadmin;
  $('#menu-app-order').hidden = superadmin;
  $('#logout').hidden = superadmin;
  $('#login').hidden = true;
  workspace.classList.toggle('has-chat-launch', !superadmin);
  $('#chat-launch').hidden = superadmin;
  if (!superadmin && location.pathname === '/chat') history.replaceState(null, '', '/changes');
  if (!canOpenWorkspacePage(location.pathname)) history.replaceState(null, '', superadmin ? '/shops' : '/');
  const shopName = $('#settings-shop-name');
  shopName.textContent = user.shop_name || '';
  shopName.hidden = !user.shop_name;
  $('#manage-users').hidden = !admin;
  $('#shop-backup-link').hidden = !admin;
  $('#trash-link').hidden = !admin;
  $('#new-user').hidden = !admin;
  $('#users-denied').hidden = admin;
  $('#users-directory').hidden = !admin;
  await navigateWorkspace(new URL(location.href), 'initial');
  startLiveSync();
}

function loadWorkspacePage(url, signal) {
  switch (url.pathname) {
    case '/': return loadTransfers(signal);
    case '/shops': return loadShops(signal);
    case '/users': return workspaceUser.role === 'admin' && loadUsers(signal);
    case '/contacts': return loadContacts(signal, true);
    case '/backup':
      return Promise.all([backup.load(signal), loadContacts(signal).catch(error => {
        if (!signal.aborted) notify(error.message);
      })]);
    case '/reports':
      return Promise.all([loadDaily(signal), loadContacts(signal).catch(error => {
        if (!signal.aborted) notify(error.message);
      })]);
    case '/list': return refreshDailyChecklist(signal);
    case '/section-5': return loadReports(signal);
    case '/section-5/day': return loadReportDay(url.searchParams.get('date'), signal);
    case '/follow-ups': return loadFollowups(signal);
    case '/changes': return loadRecentChanges(signal);
    case '/trash': return loadTrash(signal, 0);
  }
}

function showWorkspacePage(url, mode) {
  const path = url.pathname;
  workspacePath = path;
  for (const suggestions of dailyPartySuggestions) suggestions.close();
  closeTransferActions();
  $('#ledger-filter').open = false;
  for (const dialog of document.querySelectorAll('dialog[open]')) dialog.close();
  const menuPage = ['/trash', '/users', '/contacts', '/settings/appearance', '/settings/app-order', '/settings/system-backup', '/section-5', '/section-5/day'].includes(path);
  const activePath = workspaceUser.role === 'superadmin'
    ? (path === '/settings' ? '/settings/appearance' : path)
    : (menuPage ? '/settings' : path === '/follow-ups' ? '/' : path);
  for (const link of workspace.querySelectorAll('.nav-links a')) {
    if (link.pathname === activePath) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  const screen = document.getElementById(routes.get(path));
  if (path === '/settings/system-backup') {
    const full = workspaceUser.role === 'superadmin';
    $('#system-backup-title').textContent = full ? 'بک‌آپ کامل' : 'بک‌آپ مغازه';
    $('#system-backup-description').textContent = full
      ? 'اطلاعات همهٔ مغازه‌ها، حساب‌ها، مخاطبین، حواله‌ها، فیش‌ها، تاریخچه و پیام‌های قبلی در یک فایل فشرده و رمزگذاری‌شده ذخیره می‌شود؛ بدون نیاز به وارد کردن رمز.'
      : 'حواله‌ها، فیش‌ها و مخاطبین فعال این مغازه همراه کد حسابداری در یک فایل فشرده و رمزگذاری‌شده ذخیره می‌شوند؛ بدون نیاز به وارد کردن رمز.';
    $('#shop-restore-description').hidden = full;
    $('#system-backup-confirm-label').hidden = !full;
    $('#system-backup-confirm-label input').required = full;
    const restoreButton = $('#system-backup-restore-submit');
    restoreButton.textContent = full ? 'بازیابی کامل' : 'وارد کردن فایل پشتیبان';
    restoreButton.classList.toggle('danger', full);
    restoreButton.classList.toggle('primary', !full);
  }
  for (const main of screens) {
    main.hidden = main !== screen;
    main.classList.remove('screen-enter');
  }
  $('#chat-launch').hidden = workspaceUser.role === 'superadmin' || path === '/changes';
  workspace.hidden = false;
  if (path === '/') {
    const id = Number(url.searchParams.get('transfer'));
    selected = transfers.some(transfer => transfer.id === id) ? id : null;
    renderDetail();
  } else {
    selected = null;
    resetReceiptSelection();
    $('#conversation').replaceChildren();
    updateReceiptEditingLayout();
  }

  const visible = selected === null ? screen : $('#detail');
  const savedScroll = mode === 'pop' ? history.state?.scrollY : undefined;
  if (mode !== 'initial') visible.classList.add('screen-enter');
  if (selected !== null) {
    const back = $('#back-to-ledger');
    const backLabel = resultBackLabels.get(resultBackPath()) ?? 'بازگشت به حواله‌ها';
    back.setAttribute('aria-label', backLabel);
    back.title = backLabel;
    window.scrollTo(0, savedScroll ?? 0);
    if (!(desktopKeyboard && focusReceiptAmount()) && !touchNavigation) back.focus({ preventScroll: true });
  } else {
    const position = mode === 'pop' ? history.state?.resultPosition : null;
    if (path === '/' && position?.transferId) renderList(position.transferId);
    const result = position && screen.querySelector(path === '/'
      ? `[data-transfer="${position.transferId}"] .thread-link`
      : `[data-result-transfer="${position.transferId}"]` + (position.receiptId ? `[data-result-receipt="${position.receiptId}"]` : ''));
    if (position) {
      if (path === '/reports') {
        for (let details = result?.closest('details'); details; details = details.parentElement?.closest('details')) details.open = true;
      }
      const top = result ? window.scrollY + result.getBoundingClientRect().top - position.offset : position.scrollY;
      window.scrollTo(0, top);
    } else if (savedScroll !== undefined) window.scrollTo(0, savedScroll);
    else if (path === '/') scrollToLatestTransfer();
    else window.scrollTo(0, 0);
    if (mode !== 'initial' && !touchNavigation) {
      visible.tabIndex = -1;
      (result || visible).focus({ preventScroll: true });
    }
  }
  sectionGuide?.schedule();
}

async function navigateWorkspace(url, mode, resultPosition = null, confirmedTransfer = null) {
  liveRefresh?.abort();
  // The matching event is already included in the committed POST response.
  // Keep any different or unrelated pending event for normal recovery.
  if (confirmedTransfer && JSON.stringify(liveTransfers.get(confirmedTransfer.id)) === JSON.stringify(confirmedTransfer)) {
    liveTransfers.delete(confirmedTransfer.id);
  }
  if (liveTransfers.size || liveKinds.size || liveChecklist) liveReset = true;
  liveTransfers.clear();
  liveKinds.clear();
  liveChecklist = null;
  liveDraftWarning = null;
  navigation?.abort();
  const controller = new AbortController();
  navigation = controller;
  const { signal } = controller;
  try {
    try {
      if (confirmedTransfer && url.pathname === '/' && String(confirmedTransfer.id) === url.searchParams.get('transfer')) {
        // The POST already returned the authorized, committed record. Going back
        // to the ledger still performs its normal full refresh.
        transfers = mergeLiveTransfers(transfers, new Map([[confirmedTransfer.id, confirmedTransfer]]));
        ++detailRefreshSequence;
      } else await loadWorkspacePage(url, signal);
    } catch (error) {
      if (signal.aborted) return;
      notify(error.message);
      if (mode === 'push') return;
    }
    if (signal.aborted) return;
    if (mode === 'push' && url.href !== location.href) pushWorkspaceEntry(url, resultPosition);
    showWorkspacePage(url, mode);
  } finally {
    if (navigation === controller) navigation = null;
    scheduleLiveUpdates();
  }
}

document.addEventListener('click', event => {
  if (reducedMotion.matches) return;
  const control = event.target.closest('button:not(:disabled), .nav-links a, a.outline, .report-day, summary');
  if (!control?.animate) return;
  requestAnimationFrame(() => {
    if (!control.isConnected) return;
    tapAnimations.get(control)?.cancel();
    const feedback = control.animate([
      { transform: 'scale(.90)', easing: 'cubic-bezier(.15, .75, .3, 1)' },
      { transform: 'scale(1.035)', offset: .62 },
      { transform: 'scale(1)' },
    ], { duration: 120 });
    tapAnimations.set(control, feedback);
  });
}, { capture: true });

workspace.addEventListener('click', event => {
  const link = event.target.closest('a[href]');
  if (!workspacePath || !link || event.defaultPrevented || event.button !== 0
      || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey
      || link.target || link.hasAttribute('download')) return;
  const url = new URL(link.href);
  if (url.origin !== location.origin || url.hash || !canOpenWorkspacePage(url.pathname)) return;
  event.preventDefault();
  if (url.href === location.href && workspacePath === url.pathname && selected === null && !navigation) return;
  const transferId = Number(link.dataset.resultTransfer);
  const resultPosition = resultBackLabels.has(workspacePath) && Number.isSafeInteger(transferId) && transferId > 0
    ? { transferId, receiptId: Number(link.dataset.resultReceipt) || null, offset: link.getBoundingClientRect().top, scrollY: window.scrollY }
    : null;
  navigateWorkspace(url, 'push', resultPosition);
});
window.addEventListener('popstate', () => {
  const url = new URL(location.href);
  if (!workspacePath) return;
  if (canOpenWorkspacePage(url.pathname)) navigateWorkspace(url, 'pop');
  else if (routes.has(url.pathname)) {
    const home = new URL(workspaceUser.role === 'superadmin' ? '/shops' : '/', location.origin);
    history.replaceState(null, '', home);
    navigateWorkspace(home, 'pop');
  }
});

let managedMember;

async function loadShops(signal) {
  const shops = await getPageData('shops', signal);
  $('#shops-empty').hidden = shops.length > 0;
  $('#shop-list').replaceChildren(...shops.map(shop => {
    const row = node('li', undefined, 'person');
    row.dataset.shopId = shop.id;
    const details = node('div', undefined, 'person-name');
    details.append(node('strong', shop.name));
    const admin = node('p', 'بدون ادمین فعال', 'shop-admin');
    let account = null;
    if (shop.admin_id !== null) {
      account = { id: shop.admin_id, name: shop.admin_name, username: shop.admin_username };
      admin.textContent = account.name + ' · ';
      admin.append(node('bdi', account.username));
    }
    details.append(admin);
    const accountants = node('details', undefined, 'shop-accountants');
    const summary = node('summary', 'حسابداران مغازه', 'outline');
    const directory = node('div', undefined, 'shop-accountant-directory');
    accountants.append(summary, directory);
    accountants.addEventListener('toggle', () => {
      if (!accountants.open) return;
      if (!directory.childElementCount) directory.append(node('p', 'در حال بارگیری حسابداران…', 'user-empty'));
      loadShopAccountants(shop, directory).catch(error => {
        if (error.name !== 'AbortError') directory.replaceChildren(node('p', error.message, 'user-empty'));
      });
    });
    row.append(details, shopMemberControls({ shop, account, label: 'ادمین', collection: 'admin' }), accountants);
    return row;
  }));
}

async function loadShopAccountants(shop, directory) {
  const accounts = await api(`shops/${shop.id}/accountants`);
  if (!accounts.length) {
    directory.replaceChildren(node('p', 'این مغازه حسابدار فعال ندارد.', 'user-empty'));
    return;
  }
  const list = node('ul', undefined, 'shop-accountant-list');
  for (const account of accounts) {
    const row = node('li', undefined, 'person');
    row.dataset.accountId = account.id;
    const details = node('div', undefined, 'person-name');
    details.append(node('strong', account.name), node('bdi', account.username));
    row.append(details, shopMemberControls({ shop, account, label: 'حسابدار', collection: 'accountants' }));
    list.append(row);
  }
  directory.replaceChildren(list);
}

function shopMemberControls(member) {
  const { shop, account, label } = member;
  const controls = node('div', undefined, 'person-controls');
  const edit = node('button', account ? 'ویرایش ' + label : 'افزودن ادمین', 'outline');
  edit.type = 'button';
  edit.addEventListener('click', () => openShopMemberForm(member));
  controls.append(edit);
  if (account) {
    const remove = node('button', 'حذف ' + label, 'outline danger-text');
    remove.type = 'button';
    remove.addEventListener('click', () => {
      managedMember = member;
      $('#shop-member-delete-title').textContent = 'حذف ' + label + ' مغازه';
      $('#shop-member-delete-message').textContent =
        `دسترسی «${account.name}» در «${shop.name}» قطع می‌شود و نشست‌های او بسته می‌شوند. سوابق مغازه حفظ می‌شوند.`;
      $('#shop-member-delete-dialog').showModal();
    });
    controls.append(remove);
  }
  return controls;
}

function openShopMemberForm(member) {
  managedMember = member;
  const { shop, account, label } = member;
  const form = $('#shop-member-form');
  form.reset();
  form.elements.name.value = account?.name ?? '';
  form.elements.username.value = account?.username ?? '';
  form.elements.password.required = !account;
  $('#shop-member-title').textContent = account ? 'ویرایش ' + label : 'افزودن ادمین';
  $('#shop-member-context').textContent = shop.name;
  $('#shop-member-password-hint').textContent = account
    ? 'حداقل ۱۲ نویسه. برای حفظ رمز فعلی، این قسمت را خالی بگذارید.'
    : 'حداقل ۱۲ نویسه';
  form.querySelector('button[type="submit"]').textContent = account ? 'ذخیرهٔ تغییرات' : 'ساخت حساب ادمین';
  $('#shop-member-dialog').showModal();
}

function shopMemberPath({ shop, account, collection }) {
  const path = `shops/${shop.id}/${collection}`;
  return account ? path + '/' + account.id : path;
}

async function refreshManagedShop({ member, message }) {
  const { shop, account, collection } = member;
  const selector = `[data-shop-id="${shop.id}"]`;
  if (collection === 'accountants') {
    const section = $(selector + ' .shop-accountants');
    if (section) {
      await loadShopAccountants(shop, section.querySelector('.shop-accountant-directory'));
      (section.querySelector(`[data-account-id="${account.id}"] button`) ?? section.querySelector('summary')).focus();
    }
  } else {
    await loadShops();
    ($(selector + ' button') ?? $('#new-shop')).focus();
  }
  notify(message);
}

function pairedDates(date, englishFormat) {
  const key = dayKey.format(date);
  const dates = node('span', undefined, 'paired-dates');
  const english = node('time', englishFormat.format(date));
  english.lang = 'en';
  english.dir = 'ltr';
  english.dateTime = key;
  english.title = fullDate.format(date);
  const solar = node('time', solarDate.format(date), 'report-solar-date');
  solar.dir = 'ltr';
  solar.dateTime = key;
  solar.title = 'تاریخ شمسی';
  dates.append(english, solar);
  return dates;
}

function dateDivider(created) {
  const line = node('div', undefined, 'date-divider');
  line.append(pairedDates(new Date(created), dayLabel));
  return line;
}

function byRegistration(first, second) {
  return first.created.localeCompare(second.created) || first.id - second.id;
}

function datedEntries(entries, render, currentDay) {
  const ordered = entries.toSorted(byRegistration);
  const fragment = document.createDocumentFragment();
  for (const entry of ordered) {
    const day = dayKey.format(new Date(entry.created));
    if (day !== currentDay) fragment.append(dateDivider(entry.created));
    fragment.append(render(entry));
    currentDay = day;
  }
  return fragment;
}

function scrollToLatestTransfer() {
  window.scrollTo(0, document.documentElement.scrollHeight);
}

function confirmStatusChange(title, description, label) {
  const dialog = $('#status-confirm-dialog');
  if (dialog.open) return Promise.resolve(false);
  $('#status-confirm-title').textContent = title;
  $('#status-confirm-description').textContent = description;
  $('#status-confirm-submit').textContent = label;
  dialog.returnValue = '';
  return new Promise(resolve => {
    dialog.addEventListener('close', () => resolve(dialog.returnValue === 'confirm'), { once: true });
    dialog.showModal();
  });
}

function reactionBar(message, interactive = true) {
  const bar = node('span', undefined, 'reactions');
  const button = node(interactive ? 'button' : 'span', '🔥', 'reaction fire');
  const isActive = () => Boolean(message.heart_closed);
  function showReaction(control) {
    const active = isActive();
    const label = active ? 'فیش نمیاد' : 'فیش میاد';
    if (control.tagName === 'BUTTON') {
      control.setAttribute('aria-pressed', String(active));
      control.setAttribute('aria-label', 'فیش نمیاد');
    } else {
      control.dataset.active = String(active);
      control.setAttribute('role', 'img');
      control.setAttribute('aria-label', label);
    }
    control.title = label;
  }
  showReaction(button);
  bar.append(button);
  if (!interactive) return bar;
  button.type = 'button';
  button.dataset.reaction = message.id + ':fire';
  button.addEventListener('click', async event => {
    event.stopPropagation();
    const hadFocus = document.activeElement === button;
    const active = !isActive();
    if (button.disabled) return;
    const settled = deposited(message) === BigInt(message.amount);
    if ((!active || !settled) && !await confirmStatusChange(
      active ? 'روشن کردن علامت آتش' : 'برداشتن علامت آتش',
      active ? 'وضعیت این حواله به «فیش نمیاد» تغییر کند؟' : 'وضعیت این حواله به «فیش میاد» تغییر کند؟',
      active ? 'روشن کردن آتش' : 'برداشتن آتش',
    )) return;
    if (!button.isConnected || button.disabled || active === isActive()) return;
    button.disabled = true;
    try {
      const result = await api('reactions', { target: 'transfer', id: message.id, emoji: 'fire', active });
      const current = transfers.find(transfer => transfer.id === message.id);
      const wasVisible = current && matchesLedgerFilter(current);
      message.heart_closed = result.active;
      if (current) current.heart_closed = result.active;
      for (const item of document.querySelectorAll(`[data-balance-transfer="${message.id}"]`)) {
        renderTransferBalance(item, message);
      }
      if (current && wasVisible !== matchesLedgerFilter(current)) {
        renderList();
        if (hadFocus && !$('#ledger').hidden) $('#ledger-filter summary').focus();
      }
      for (const control of document.querySelectorAll(`[data-reaction="${button.dataset.reaction}"]`)) {
        showReaction(control);
      }
    } catch (issue) {
      notify(issue.message);
    } finally {
      button.disabled = false;
    }
  });
  return bar;
}

function transferMessage(transfer, { showProgress = false, highlighted = {}, timestamp } = {}) {
  const message = node('span', undefined, 'transfer-message');
  const line = node('span', undefined, 'transfer-line');
  line.dir = 'rtl';
  const value = (field, text) => highlighted[field] ? node('mark', text, 'transfer-search-match') : text;
  const amount = node('bdi');
  amount.append(value('transferAmount', money(transfer.amount)));
  line.append(amount, ' ', value('sender', transfer.sender), ' به ');
  if (transfer.description) {
    const description = node('bdi');
    description.append(value('description', transfer.description));
    line.append(node('span', '(', 'transfer-description-paren'), description,
      node('span', ')', 'transfer-description-paren'), ' ');
  }
  line.append(value('recipient', transfer.recipient));
  if (transfer.baabroo) line.append(' باابرو');
  const metadata = node('small');
  if (transfer.author) metadata.append(transfer.author, ' · ');
  metadata.append(timestamp ?? time.format(new Date(transfer.created)));
  message.append(node('span', 'حواله بانکی', 'message-label'), line, metadata);
  if (transfer.system_registered) message.append(node('span', '✓ ثبت‌شده در سیستم', 'system-registered-label'));
  if (showProgress) message.append(transferProgress(transfer));
  return message;
}

function transferPreview(transfer, { highlighted, timestamp, interactive = true, showPaid = false } = {}) {
  const intro = node('div', undefined, 'original-message');
  intro.append(transferMessage(transfer, { showProgress: true, highlighted, timestamp }), reactionBar(transfer, interactive));
  return transferItem(intro, transfer, { showPaid });
}

function transferProgress(transfer) {
  const target = BigInt(transfer.amount);
  const paid = deposited(transfer);
  const covered = paid > target ? target : paid;
  const percentage = Number(covered * 10000n / target) / 100;
  const progress = node('span', undefined, 'transfer-progress');
  progress.setAttribute('role', 'progressbar');
  progress.setAttribute('aria-label', 'پیشرفت واریز حواله');
  progress.setAttribute('aria-valuenow', String(percentage));
  const caption = `${money(paid)} واریز شده از ${money(target)}`
    + (paid > target ? `، اضافه‌واریز ${money(paid - target)}` : '');
  progress.setAttribute('aria-valuetext', caption);
  progress.title = caption;

  const track = node('span', undefined, 'transfer-progress-track');
  const fill = node('span', undefined, 'transfer-progress-fill');
  fill.style.inlineSize = percentage + '%';
  track.append(fill);
  progress.append(track);
  if (paid >= target) progress.classList.add('transfer-progress-complete');
  if (paid > target) {
    progress.classList.add('transfer-progress-excess');
    const extra = node('span', undefined, 'transfer-progress-overage');
    const excess = paid - target;
    const extraPercentage = excess >= target ? 100 : Number(excess * 10000n / target) / 100;
    extra.style.inlineSize = extraPercentage * 0.12 + '%';
    progress.append(extra);
  }
  return progress;
}

function transferItem(card, transfer, { showPaid = false } = {}) {
  const item = node('div', undefined, 'transfer-item');
  item.dataset.balanceTransfer = transfer.id;
  if (showPaid) item.dataset.showPaid = "true";
  card.classList.toggle('is-followup-pending', Boolean(transfer.followup_pending));
  card.classList.toggle('is-system-registered', Boolean(transfer.system_registered));
  item.append(card);
  renderTransferBalance(item, transfer);
  return item;
}

function renderTransferBalance(item, transfer) {
  const reportBalance = item.querySelector('.report-balance');
  const container = reportBalance ?? item.querySelector(':scope > :is(.row, .original-message) > .reactions') ?? item;
  for (const badge of container.querySelectorAll(':scope > .balance-badge')) badge.remove();
  const paid = deposited(transfer);
  const showPaid = item.dataset.showPaid === 'true';
  if (showPaid) {
    const badge = node('span', 'واریزی ', 'balance-badge balance-paid');
    badge.dir = 'rtl';
    badge.append(node('bdi', money(paid)));
    container.append(badge);
  }
  const difference = paid - BigInt(transfer.amount);
  if (difference !== 0n) {
    const excess = difference > 0n;
    const status = excess ? 'اضافه‌واریز' : (transfer.heart_closed ? 'کسری' : 'مانده');
    const style = excess ? 'balance-excess' : (transfer.heart_closed ? 'balance-shortage' : 'balance-remaining');
    const badge = node('span', status + ' ', 'balance-badge ' + style);
    badge.dir = 'rtl';
    badge.append(node('bdi', money(excess ? difference : -difference)));
    container.append(badge);
  } else if (reportBalance) {
    container.append(node('span', 'تسویه‌شده', 'balance-badge report-balance-settled'));
  } else if (showPaid) {
    const badge = node('span', 'مانده ', 'balance-badge balance-remaining');
    badge.dir = 'rtl';
    badge.append(node('bdi', money(0n)));
    container.append(badge);
  }
}

function deposited(transfer) {
  return transfer.receipts.reduce((total, receipt) => total + BigInt(receipt.amount), 0n);
}

function reportTransferLink(transfer, details) {
  const link = node('a', undefined, 'daily-transfer');
  link.href = '/?transfer=' + transfer.id;
  link.dataset.resultTransfer = transfer.id;
  link.append(transferMessage(transfer));
  if (details) link.append(details);
  return link;
}

function followupCard(entry) {
  const { id, transfer, note, result } = entry;
  const pending = Boolean(transfer.followup_pending);
  const card = node('article', undefined, 'followup-entry');
  card.dataset.followup = id;
  card.classList.toggle('is-followup-pending', pending);
  card.classList.toggle('is-system-registered', Boolean(transfer.system_registered));
  card.append(node('span', pending ? 'بلاتکلیف' : 'انجام شد',
    'balance-badge ' + (pending ? 'followup-pending-tag' : 'balance-excess')));
  const transferDate = node('div', undefined, 'followup-transfer-date');
  transferDate.append(node('span', 'تاریخ حواله'), pairedDates(new Date(transfer.created), fullDate));
  card.append(transferDate);
  const link = reportTransferLink(transfer);
  link.append(node('span', 'باز کردن حواله و ثبت فیش', 'followup-open-label'));
  card.append(link);
  if (note) {
    const text = node('p', note);
    text.dir = 'auto';
    card.append(node('strong', 'توضیح پیگیری'), text);
  }
  if (result !== null) {
    const text = node('p', result);
    text.dir = 'auto';
    card.append(node('strong', pending ? 'نتیجهٔ پیگیری قبلی' : 'نتیجهٔ پیگیری'), text);
  }
  const controls = node('div', undefined, 'settings-actions');
  for (const [mode, label] of [
    ['note', note ? 'ویرایش توضیح' : 'افزودن توضیح'],
    ['result', pending ? 'انجام شد' : 'ویرایش نتیجه'],
    ['remove', 'برداشتن از پیگیری'],
  ]) {
    const button = node('button', label, 'outline');
    button.type = 'button';
    button.addEventListener('click', () => openFollowup(mode, entry));
    controls.append(button);
  }
  if (!pending) {
    const reopen = node('button', 'بازگشت به بلاتکلیف', 'outline');
    reopen.type = 'button';
    reopen.addEventListener('click', async () => {
      reopen.disabled = true;
      try {
        await api('follow-ups/' + id, { reopen: true }, 'PATCH');
        if (workspacePath === '/follow-ups') await refreshFollowup(id);
      } catch (issue) {
        notify(issue.message);
      } finally {
        reopen.disabled = false;
      }
    });
    controls.prepend(reopen);
  }
  card.append(controls);
  return card;
}

async function loadFollowups(signal) {
  const entries = await getPageData('follow-ups', signal);
  const list = $('#followups-list');
  const days = new Map();
  for (const entry of entries) {
    const added = entry.added_at ? new Date(entry.added_at) : null;
    const day = added && Number.isFinite(added.getTime()) ? dayKey.format(added) : '';
    if (!days.has(day)) {
      const group = node('section', undefined, 'followup-day');
      const heading = node('h2', day ? 'افزوده‌شده در ' : 'تاریخ افزودن نامشخص');
      heading.id = 'followup-day-' + (day || 'unknown');
      if (day) heading.append(pairedDates(added, fullDate));
      group.setAttribute('aria-labelledby', heading.id);
      group.append(heading);
      days.set(day, group);
    }
    days.get(day).append(followupCard(entry));
  }
  list.replaceChildren(...[...days.keys()].sort().map(day => days.get(day)));
  $('#followups-empty').hidden = entries.length !== 0;
}

async function refreshFollowup(id) {
  await loadFollowups();
  if (workspacePath !== '/follow-ups') return;
  const card = $(`[data-followup="${id}"]`) ?? $('.followup-entry');
  (card?.querySelector('a') ?? $('#followups')).focus({ preventScroll: true });
}

function reportTransferWithReceipts(transfer, receiptsOpen) {
  const result = node('article', undefined, 'report-transfer');
  result.dataset.balanceTransfer = transfer.id;
  result.classList.toggle('is-followup-pending', Boolean(transfer.followup_pending));
  result.classList.toggle('is-system-registered', Boolean(transfer.system_registered));
  const transferLink = reportTransferLink(transfer);
  transferLink.classList.add('report-transfer-link');
  result.append(transferLink, reactionBar(transfer, false));
  const balance = node('span', undefined, 'report-balance');
  if (transfer.receipts.length) {
    const receipts = node('details', undefined, 'report-receipts');
    receipts.dataset.transferId = transfer.id;
    receipts.open = receiptsOpen;
    const summary = node('summary', undefined, 'report-card-footer');
    const label = node('span', number.format(transfer.receipts.length) + ' فیش', 'report-receipt-count');
    summary.append(balance, label);
    const list = node('div', undefined, 'report-receipt-list');
    const populate = () => {
      if (!receipts.open || list.childElementCount) return;
      list.append(datedEntries(transfer.receipts, receipt => {
        const entry = node('div', undefined, 'receipt');
        entry.append(receiptMessage(receipt));
        return entry;
      }, dayKey.format(new Date(transfer.created))));
    };
    receipts.append(summary, list);
    populate();
    receipts.addEventListener('toggle', populate);
    result.append(receipts);
  } else {
    const footer = node('div', undefined, 'report-card-footer');
    footer.append(balance, node('span', 'بدون فیش', 'report-receipt-count'));
    result.append(footer);
  }
  renderTransferBalance(result, transfer);
  return result;
}

const dailyFields = {
  description: 'اسم حساب',
  sender: 'بستانکار',
  recipient: 'بدهکار',
};

async function copyMillionTomanAmount(total, { fullToman = false } = {}) {
  const value = fullToman ? tomanAmount(total) + ' تومان' : millionTomanAmount(total);
  return copyAmountText(value, fullToman ? 'مبلغ به تومان کپی شد.' : 'مبلغ به میلیون تومان کپی شد.');
}

async function copyAmountText(value, successMessage) {
  try {
    await navigator.clipboard.writeText(value);
  } catch {
    const previous = document.activeElement;
    const field = node('textarea');
    field.value = value;
    field.readOnly = true;
    field.style.cssText = 'position:fixed;inset:0 auto auto 0;opacity:0;pointer-events:none';
    document.body.append(field);
    let copied = false;
    try {
      field.select();
      field.setSelectionRange(0, value.length);
      copied = document.execCommand('copy');
    } catch { /* Clipboard may be blocked by the browser. */ }
    finally {
      field.remove();
      previous?.focus({ preventScroll: true });
    }
    if (!copied) {
      notify('کپی مبلغ امکان‌پذیر نبود.');
      return;
    }
  }
  notify(successMessage);
}

const changeLabels = {
  'transfer-deleted': 'حذف حواله', 'receipt-deleted': 'حذف فیش', 'receipts-deleted': 'حذف گروهی فیش‌ها',
  'overpayment': 'اضافه‌واریز', 'fire-shortage': 'آتش‌زدن حواله ناقص',
};

async function loadRecentChanges(signal) {
  const rows = await getPageData('recent-changes', signal);
  signal?.throwIfAborted();
  const list = $('#changes-list');
  const fragment = document.createDocumentFragment();
  let day;
  for (const change of rows) {
    const key = dayKey.format(new Date(change.created));
    if (day !== key) { fragment.append(dateDivider(change.created)); day = key; }
    const card = node(change.available ? 'a' : 'article', undefined, 'change-card');
    if (change.available) {
      card.href = '/?transfer=' + change.transfer_id;
      card.dataset.resultTransfer = change.transfer_id;
    }
    const heading = node('div', undefined, 'change-heading');
    const clock = node('time', time.format(new Date(change.created)));
    clock.dateTime = change.created;
    heading.append(node('strong', changeLabels[change.action] ?? 'تغییر'), clock);
    card.append(heading, node('span', change.actor, 'change-actor'), node('p', change.subject));
    if (change.amount !== null) {
      const amount = node('span', undefined, 'change-amount');
      if (change.action === 'overpayment') amount.append('مازاد: ');
      if (change.action === 'fire-shortage') amount.append('کسری: ');
      amount.append(node('bdi', money(change.amount)), ' ', node('small', 'میلیون تومان'));
      card.append(amount);
    }
    if (change.detail) card.append(node('small', change.detail));
    fragment.append(card);
  }
  list.replaceChildren(fragment);
  $('#changes-empty').hidden = rows.length > 0;
}

async function loadTrash(signal, page = trashPage) {
  const sequence = ++trashSequence;
  const generation = sessionGeneration;
  const result = await getPageData('trash?page=' + page, signal);
  signal?.throwIfAborted();
  if (sequence !== trashSequence || generation !== sessionGeneration || workspaceUser?.role !== 'admin') return;
  if (!result.items.length && result.page > 0) return loadTrash(signal, 0);
  trashPage = result.page;
  const fragment = document.createDocumentFragment();
  for (const item of result.items) {
    const card = node('article', undefined, 'trash-card');
    const type = item.kind === 'transfer' ? 'حواله' : 'فیش';
    const heading = node('div', undefined, 'trash-card-heading');
    heading.append(node('strong', type, 'trash-kind'), node('span', undefined, 'trash-amount'));
    heading.lastElementChild.append(node('bdi', money(item.amount)), ' ', node('small', 'میلیون تومان'));
    const subject = node('p', item.sender + ' به ' + item.recipient + (item.description ? ' (' + item.description + ')' : ''));
    const deletion = new Date(item.deleted_at), expiry = new Date(item.expires_at), original = new Date(item.created);
    const metadata = node('div', undefined, 'trash-metadata');
    metadata.append(node('span', 'حذف‌کننده: ' + (item.deleted_by ?? 'ثبت نشده')),
      node('span', 'ثبت: ' + solarDate.format(original) + '، ' + time.format(original)),
      node('span', 'حذف: ' + solarDate.format(deletion) + '، ' + time.format(deletion)),
      node('span', 'مهلت بازیابی: ' + solarDate.format(expiry) + '، ' + time.format(expiry)));
    card.append(heading, subject, metadata);
    if (item.kind === 'transfer') card.append(node('small', number.format(item.receipt_count) + ' فیش همراه حواله بازیابی می‌شود.', 'trash-hint'));
    else {
      if (item.note) card.append(node('small', 'توضیحات فیش: ' + item.note));
      if (item.tracking_code) card.append(node('small', 'کد پیگیری: ' + item.tracking_code));
      if (item.parent_deleted) card.append(node('small', 'ابتدا حواله مربوطه را بازیابی کنید.', 'trash-hint'));
    }
    const restore = node('button', 'بازیابی ' + type, 'outline trash-restore');
    restore.type = 'button';
    restore.dataset.trashKey = item.kind + ':' + item.id + ':' + item.token;
    restore.disabled = Boolean(item.parent_deleted);
    restore.addEventListener('click', async () => {
      if (restore.disabled || workspacePath !== '/trash' || generation !== sessionGeneration) return;
      restore.disabled = true;
      let committed = false;
      try {
        const description = item.kind === 'transfer'
          ? 'این حواله و فیش‌های همراه آن به دفتر بازگردند؟'
          : 'این فیش به حواله بازگردد؟ ثبت در حسابداری از این فیش به بعد باید دوباره بررسی شود.';
        if (!await confirmStatusChange('بازیابی ' + type, description, 'بازیابی')) return;
        if (generation !== sessionGeneration || workspacePath !== '/trash' || !restore.isConnected) return;
        await api('trash/restore', { kind: item.kind, id: item.id, token: item.token });
        committed = true;
        if (generation !== sessionGeneration || workspacePath !== '/trash') return;
        notify(type + ' بازیابی شد.');
        await loadTrash().catch(() => notify('بازیابی انجام شد؛ برای دریافت دوباره لیست، به‌روزرسانی را بزنید.'));
        $('#trash-refresh').focus({ preventScroll: true });
      } catch (issue) {
        if (generation === sessionGeneration && workspacePath === '/trash') {
          notify(issue.message);
          if ([404, 409].includes(issue.status)) await loadTrash().catch(() => {});
        }
      } finally { restore.disabled = committed || Boolean(item.parent_deleted); }
    });
    card.append(restore);
    fragment.append(card);
  }
  $('#trash-list').replaceChildren(fragment);
  $('#trash-empty').hidden = result.items.length > 0;
  $('#trash-pages').hidden = !result.more && trashPage === 0;
  $('#trash-prev').disabled = trashPage === 0;
  $('#trash-next').disabled = !result.more;
  $('#trash-page-number').textContent = 'صفحه ' + number.format(trashPage + 1);
}

function groupDailyTransfers(rows) {
  const groups = new Map();
  for (const row of rows) {
    const { transfer, receipt } = row;
    if (!groups.has(transfer.id)) groups.set(transfer.id, { transfer, rows: [], total: 0n });
    const group = groups.get(transfer.id);
    group.rows.push(row);
    group.total += BigInt(receipt.amount);
  }
  return [...groups.values()];
}

function dailyTransferCard({ transfer, rows, total }, names) {
  // Use the same full-transfer preview and card styles as search, without
  // replacing transfer.receipts with the selected day's subset.
  const card = node('article', undefined, 'backup-entry backup-screen-entry daily-transfer-card');
  card.classList.toggle('is-system-registered', Boolean(transfer.system_registered));
  card.classList.toggle('is-followup-pending', Boolean(transfer.followup_pending));
  const date = node('time');
  date.dateTime = transfer.created;
  const created = new Date(transfer.created);
  date.append(weekday.format(created) + ' ' + solarDate.format(created), ' · ', time.format(created));
  const highlighted = { sender: Boolean(names.sender), recipient: Boolean(names.recipient), description: Boolean(names.description) };
  const preview = transferPreview(transfer, { highlighted, timestamp: date, interactive: false });
  preview.classList.add('backup-transfer-preview');
  const open = node('a', undefined, 'backup-transfer-link');
  open.dataset.resultTransfer = transfer.id;
  open.href = '/?transfer=' + transfer.id;
  open.append(preview);
  card.append(open);

  const details = node('details', undefined, 'report-receipts daily-transfer-receipts');
  details.dataset.transferId = transfer.id;
  const summary = node('summary', undefined, 'report-card-footer');
  const subtotal = node('span', 'جمع این روز: ', 'daily-transfer-subtotal');
  subtotal.append(node('bdi', money(total)), ' میلیون تومان');
  const count = node('span', number.format(rows.length) + ' فیش این روز', 'report-receipt-count');
  summary.append(subtotal, count);
  const receipts = node('div', undefined, 'report-receipt-list');
  for (const { receipt, excess } of rows) {
    const entry = node('a', undefined, 'receipt daily-receipt-link');
    entry.href = open.href;
    entry.dataset.resultTransfer = transfer.id;
    entry.dataset.resultReceipt = receipt.id;
    entry.append(receiptMessage(receipt));
    if (excess > 0n) {
      const badge = node('span', 'اضافه‌واریز: ', 'balance-badge balance-excess daily-receipt-excess');
      badge.append(node('bdi', tomanAmount(excess, { grouped: false })), ' تومان');
      entry.append(badge);
    }
    receipts.append(entry);
  }
  details.append(summary, receipts);
  card.append(details);
  return card;
}

function dailyRole({ names, rows, total, excess, count }, index) {
  const title = names.sender && names.recipient ? names.sender + ' به ' + names.recipient
    : names.sender || names.recipient || names.description;
  const role = names.sender && names.recipient ? 'بستانکار به بدهکار'
    : names.sender ? dailyFields.sender : names.recipient ? dailyFields.recipient : dailyFields.description;
  const section = node('section', undefined, 'daily-role daily-result');
  const heading = node('h2', title);
  heading.id = 'daily-role-' + index;
  heading.dir = 'auto';
  section.setAttribute('aria-labelledby', heading.id);
  const header = node('header', undefined, 'daily-result-heading');
  header.append(heading, node('span', role, 'daily-result-term'));
  if (names.description && (names.sender || names.recipient)) {
    const account = node('div', 'اسم حساب: ' + names.description, 'daily-result-account');
    header.append(account);
  }
  section.append(header);

  const summary = node('div', undefined, 'daily-summary');
  summary.append(node('span', shownDay === dayKey.format(new Date()) ? 'جمع فیش‌های امروز' : 'جمع فیش‌های این روز', 'daily-summary-label'));
  const paidTile = node('div', undefined, 'daily-total');
  paidTile.append(node('bdi', tomanAmount(total)), node('span', 'تومان', 'daily-unit'));
  const meta = node('div', undefined, 'daily-summary-meta');
  const copy = node('button', 'کپی مبلغ', 'outline daily-copy');
  copy.title = 'کپی مبلغ به تومان';
  copy.type = 'button';
  copy.addEventListener('click', () => copyMillionTomanAmount(total, { fullToman: true }));
  meta.append(node('span', number.format(count) + ' فیش', 'daily-count'), copy);
  const excessTile = node('div', undefined, 'daily-excess-summary');
  const excessAmount = node('strong');
  excessAmount.append(node('bdi', tomanAmount(excess)), ' تومان');
  excessTile.classList.toggle('has-excess', excess > 0n);
  excessTile.append(node('span', 'از جمع بالا، اضافه‌واریز امروز'), excessAmount);
  summary.append(paidTile, excessTile, meta);
  section.append(summary);
  const groups = groupDailyTransfers(rows);
  const list = node('div', undefined, 'daily-group');
  for (const group of groups) list.append(dailyTransferCard(group, names));
  const expression = node('div', undefined, 'daily-expression');
  expression.dir = 'ltr';
  // Terms and total share the same exact million-toman unit.
  expression.textContent = dailyReceiptExpression(rows, total);
  const unitLabel = node('small', 'مبالغ به میلیون تومان');
  const details = node('details', undefined, 'daily-receipt-details');
  details.append(node('summary', 'جزئیات حواله‌ها (' + number.format(groups.length) + ')'), list);
  section.append(unitLabel, expression, details);
  return section;
}

const dailySearchForm = $('#daily-search-form');
const dailySearchFields = [...dailySearchForm.querySelectorAll('input[type="search"]')];

function renderDailyResults(preserveOpen = false) {
  const output = $('#daily-results');
  const filters = dailySearchFields.map(input => ({
    field: input.name,
    query: contactKey(normalizeDigits(input.value)),
    exact: Boolean(input.dataset.selectedContact === input.value),
  })).filter(filter => filter.query);
  if (!filters.length) {
    output.replaceChildren();
    return;
  }
  const groups = dailyReceipts(dailyTransfers, filters, shownDay);
  if (!groups.length) {
    output.replaceChildren(node('p', 'برای این روز فیشی مطابق جست‌وجو پیدا نشد.', 'contact-empty daily-result'));
    return;
  }
  const opened = new Map((preserveOpen ? [...output.querySelectorAll('.daily-role')] : []).map(section => [
    section.querySelector('h2')?.textContent,
    { group: Boolean(section.querySelector('.daily-receipt-details')?.open),
      transfers: new Set([...section.querySelectorAll('.daily-transfer-receipts[open]')].map(details => details.dataset.transferId)) },
  ]));
  const results = groups.map(dailyRole);
  for (const section of results) {
    const saved = opened.get(section.querySelector('h2')?.textContent);
    if (!saved) continue;
    section.querySelector('.daily-receipt-details').open = saved.group;
    for (const details of section.querySelectorAll('.daily-transfer-receipts')) details.open = saved.transfers.has(details.dataset.transferId);
  }
  output.replaceChildren(...results);
}

function renderDaily(now = new Date(), preserveOpen = false) {
  const today = dayKey.format(now);
  shownDay = dailySelectedDay || today;
  $('#daily-date').replaceChildren(pairedDates(new Date(shownDay + 'T12:00:00Z'), dayLabel));
  $('#daily-back-today').hidden = shownDay === today;
  renderDailyResults(preserveOpen);
}

async function loadDaily(signal, preserveOpen = false) {
  dailyTransfers = await getPageData('transfers', signal);
  renderDaily(new Date(), preserveOpen);
}

function renderChecklistDate(now = new Date()) {
  const day = checklistSelectedDay || dayKey.format(now);
  if (checklistShownDay !== day) {
    dailyChecklistSequence++;
    dailyChecklistEntries = null;
    $('#daily-checklist-list').replaceChildren();
    $('#daily-checklist-count').textContent = '';
    $('#daily-checklist-status').hidden = true;
  }
  checklistShownDay = day;
  const field = $('#daily-checklist-date');
  field.dataset.day = day;
  field.querySelector('bdi').textContent = solarDate.format(new Date(day + 'T12:00:00Z'));
}

function dailyChecklistStatus(message = '') {
  const status = $('#daily-checklist-status');
  status.textContent = message;
  status.hidden = !message;
}

function renderDailyChecklist(entries) {
  const list = $('#daily-checklist-list');
  const focused = document.activeElement;
  const focusKey = focused?.dataset?.checklistKey;
  const focusType = focused?.dataset?.checklistAction;
  if (JSON.stringify(entries) !== JSON.stringify(dailyChecklistEntries)) {
    dailyChecklistEntries = entries;
    let restoreFocus;
    list.replaceChildren(...entries.map(entry => {
      const row = node('li', undefined, 'daily-checklist-row' + (entry.completed ? ' is-completed' : ''));
      const toggle = node('button', undefined, 'daily-checklist-toggle');
      toggle.type = 'button';
      toggle.dataset.checklistKey = entry.key;
      toggle.dataset.checklistAction = 'toggle';
      toggle.setAttribute('aria-pressed', String(entry.completed));
      toggle.setAttribute('aria-label', 'جمع ارسال شد: ' + entry.name);
      const circle = node('span', entry.completed ? '✓' : '', 'daily-checklist-circle');
      circle.setAttribute('aria-hidden', 'true');
      toggle.append(circle);
      toggle.addEventListener('click', () => saveDailyChecklist(entry));
      const name = node('button', entry.name, 'daily-checklist-name');
      name.type = 'button';
      name.dir = 'auto';
      name.dataset.checklistKey = entry.key;
      name.dataset.checklistAction = 'name';
      name.addEventListener('click', () => openDailyRecipient(entry.name));
      row.append(toggle, name);
      if (entry.completed && entry.completedBy) {
        const actor = node('bdi', entry.completedBy, 'daily-checklist-actor');
        actor.title = 'تیک زده توسط: ' + entry.completedBy;
        actor.setAttribute('aria-label', actor.title);
        row.append(actor);
      }
      if (focusKey === entry.key) restoreFocus = focusType === 'toggle' ? toggle : name;
      return row;
    }));
    restoreFocus?.focus({ preventScroll: true });
  }
  $('#daily-checklist-count').textContent = number.format(entries.filter(entry => entry.completed).length)
    + ' از ' + number.format(entries.length) + ' نفر';
  dailyChecklistStatus(entries.length ? '' : 'برای این روز طرف دومی ثبت نشده است.');
}

async function refreshDailyChecklist(signal) {
  renderChecklistDate();
  if (dailyChecklistSaving) return;
  const day = checklistShownDay;
  const sequence = ++dailyChecklistSequence;
  if (!dailyChecklistEntries) dailyChecklistStatus('در حال دریافت لیست…');
  try {
    const entries = await getPageData('daily-checklist?day=' + encodeURIComponent(day), signal);
    if (sequence !== dailyChecklistSequence || day !== checklistShownDay) return;
    renderDailyChecklist(entries);
  } catch (issue) {
    if (sequence === dailyChecklistSequence && issue.name !== 'AbortError') dailyChecklistStatus(issue.message);
  }
}

async function saveDailyChecklist(entry) {
  if (dailyChecklistSaving || !checklistShownDay) return;
  const day = checklistShownDay;
  const generation = sessionGeneration;
  dailyChecklistSaving = true;
  dailyChecklistSequence++;
  let confirmed = false;
  try {
    const entries = await api('daily-checklist', { day, key: entry.key, fingerprint: entry.fingerprint, completed: !entry.completed });
    if (day === checklistShownDay && generation === sessionGeneration) {
      renderDailyChecklist(entries);
      confirmed = true;
    }
  } catch (issue) {
    if (issue.name !== 'AbortError' && generation === sessionGeneration) notify(issue.message);
  } finally {
    if (generation === sessionGeneration) {
      dailyChecklistSaving = false;
      if (workspacePath === '/list' && (!confirmed || !liveConnected)) refreshDailyChecklist();
    }
  }
}

async function openDailyRecipient(name) {
  const day = checklistShownDay;
  if (!day) return;
  const generation = sessionGeneration;
  dailySelectedDay = day === dayKey.format(new Date()) ? '' : day;
  for (const input of dailySearchFields) {
    input.value = input.name === 'recipient' ? name : '';
    delete input.dataset.selectedContact;
    if (input.name === 'recipient') input.dataset.selectedContact = name;
  }
  for (const suggestions of dailyPartySuggestions) suggestions.close();
  $('#daily-results').replaceChildren(node('p', 'در حال دریافت جمع…', 'contact-empty daily-result'));
  try {
    await navigateWorkspace(new URL('/reports', location.origin), 'push');
    if (generation === sessionGeneration && workspacePath === '/reports' && day === shownDay) {
      $('#daily-results').scrollIntoView({ block: 'nearest' });
    }
  } catch (issue) {
    if (issue.name !== 'AbortError' && generation === sessionGeneration && day === shownDay) {
      $('#daily-results').replaceChildren(node('p', issue.message, 'contact-empty daily-result'));
    }
  }
}

function selectDailyChecklistDay(value) {
  const today = dayKey.format(new Date());
  checklistSelectedDay = value && value < today ? value : '';
  refreshDailyChecklist();
}

async function loadReports(signal) {
  reportTransfers = await getPageData('transfers', signal);
  renderReports(reportTransfers);
}

function renderReports(entries) {
  const report = $('#report-days');
  const days = new Map();
  for (const entry of entries) {
    const key = dayKey.format(new Date(entry.created));
    if (!days.has(key)) days.set(key, []);
    days.get(key).push(entry);
  }
  const orderedDays = [...days].toSorted(([first], [second]) => second.localeCompare(first));
  report.replaceChildren(...orderedDays.map(([key, dayTransfers]) => {
    const day = new Date(dayTransfers[0].created);
    const link = node('a', undefined, 'report-day');
    link.dataset.day = key;
    link.href = '/section-5/day?date=' + encodeURIComponent(key);
    const dateLabel = node('span', undefined, 'report-day-label');
    dateLabel.append(node('strong', weekday.format(day)), pairedDates(day, fullDate));
    const count = node('span', undefined, 'report-count');
    count.dir = 'rtl';
    count.append(node('bdi', number.format(dayTransfers.length)), ' حواله');
    const arrow = node('span', '‹', 'report-day-arrow');
    arrow.setAttribute('aria-hidden', 'true');
    link.append(dateLabel, count, arrow);
    return link;
  }));
  filterReportDays();
}

async function loadReportDay(day, signal) {
  reportTransfers = await getPageData('transfers', signal);
  renderReportDay(day, reportTransfers);
}

function renderReportDay(day, entries) {
  const list = $('#report-day-results');
  const openReceipts = new Set([...list.querySelectorAll('.report-receipts[open]')].map(group => group.dataset.transferId));
  const parsed = /^\d{4}-\d{2}-\d{2}$/.test(day ?? '') ? new Date(day + 'T12:00:00Z') : null;
  const validDay = parsed && Number.isFinite(parsed.getTime()) && dayKey.format(parsed) === day;
  const dayTransfers = validDay ? entries.filter(entry => dayKey.format(new Date(entry.created)) === day) : [];
  const date = $('#report-day-date');
  date.replaceChildren();
  if (validDay) date.append(node('strong', weekday.format(parsed)), pairedDates(parsed, fullDate));
  $('#report-day-count').textContent = number.format(dayTransfers.length) + ' حواله';
  $('#report-day-count').hidden = !validDay;
  const empty = $('#report-day-empty');
  empty.textContent = validDay ? 'برای این روز حواله‌ای ثبت نشده است.' : 'تاریخ انتخاب‌شده معتبر نیست.';
  empty.hidden = dayTransfers.length > 0;
  list.replaceChildren(datedEntries(dayTransfers,
    transfer => reportTransferWithReceipts(transfer, openReceipts.has(String(transfer.id))), day));
}

function filterReportDays() {
  const from = $('#report-date-from');
  const to = $('#report-date-to');
  const start = Date.parse(from.dataset.day);
  const end = Date.parse(to.dataset.day);
  const reversed = start > end;
  const hasFilter = Boolean(from.dataset.day || to.dataset.day);
  $('#report-date-clear').disabled = !hasFilter;
  from.setAttribute('aria-invalid', String(reversed));
  to.setAttribute('aria-invalid', String(reversed));
  let visible = 0;
  for (const row of $('#report-days').children) {
    const day = Date.parse(row.dataset.day);
    row.hidden = reversed || day < start || day > end;
    if (!row.hidden) visible++;
  }
  const status = $('#report-date-status');
  status.hidden = visible > 0;
  if (reversed) {
    status.textContent = 'تاریخ شروع باید قبل از تاریخ پایان یا برابر با آن باشد.';
  } else {
    status.textContent = hasFilter ? 'در این بازه حواله‌ای ثبت نشده است.' : 'هنوز حواله‌ای ثبت نشده است.';
  }
}

// Keep recent cards visible first, without changing the underlying complete
// data used for filtering, keyboard navigation, reports or direct links.
function ledgerWindow(entries, limit, requiredId = null) {
  const ordered = entries.toSorted(byRegistration);
  const required = requiredId === null ? -1 : ordered.findIndex(entry => entry.id === requiredId);
  const visibleLimit = Math.max(limit, required < 0 ? 0 : ordered.length - required);
  const start = Math.max(0, ordered.length - visibleLimit);
  return { entries: ordered.slice(start), remaining: start, limit: visibleLimit };
}

function reconcileLedgerNodes(list, desired) {
  const keep = new Set(desired);
  for (const child of [...list.children]) if (!keep.has(child)) child.remove();
  let cursor = list.firstElementChild;
  for (const child of desired) {
    if (child === cursor) cursor = cursor.nextElementSibling;
    else list.insertBefore(child, cursor);
  }
}

function createLedgerCard(transfer) {
  const row = node('article', undefined, 'row');
  row.tabIndex = -1;
  row.dataset.transfer = transfer.id;
  const thread = node('button', undefined, 'thread-link');
  thread.type = 'button';
  if (transfer.canEdit) thread.setAttribute('aria-keyshortcuts', 'Shift+F10 ContextMenu Delete');
  const arrow = node('span', '›');
  arrow.setAttribute('aria-hidden', 'true');
  const label = node('span');
  label.dir = 'rtl';
  if (transfer.receipts.length) {
    label.append(node('bdi', number.format(transfer.receipts.length)), ' فیش');
  } else {
    label.textContent = 'ثبت فیش';
  }
  thread.append(label, arrow);
  row.append(transferMessage(transfer, { showProgress: true }), reactionBar(transfer), thread);
  return transferItem(row, transfer);
}

function renderList(requiredId = null) {
  const list = $('#transfers');
  const hasFilters = ledgerFilters.size > 0;
  const visible = hasFilters ? transfers.filter(matchesLedgerFilter) : transfers;
  $('#ledger-filter-empty').hidden = !hasFilters || visible.length > 0;
  const selectedLabels = [];
  for (const option of document.querySelectorAll('[data-ledger-filter]')) {
    option.checked = ledgerFilters.has(option.dataset.ledgerFilter);
    if (option.checked) selectedLabels.push(document.getElementById(option.getAttribute('aria-labelledby')).textContent);
  }
  const filterCount = $('#ledger-filter-count');
  filterCount.hidden = !hasFilters;
  filterCount.textContent = number.format(ledgerFilters.size) + ' فیلتر فعال';
  const filterLabel = hasFilters ? 'فیلتر فعال، ' + selectedLabels.join('، ') : 'فیلتر حواله‌ها';
  const filterButton = $('#ledger-filter summary');
  filterButton.setAttribute('aria-label', filterLabel);
  filterButton.title = filterLabel;
  $('#ledger-filter').classList.toggle('has-selection', hasFilters);
  $('#ledger-filter-clear').hidden = !hasFilters;
  const view = ledgerWindow(visible, ledgerVisibleLimit, requiredId);
  ledgerVisibleLimit = view.limit;
  const existing = new Map([...list.children].map(child => [child.dataset.ledgerKey, child]));
  const desired = [];
  if (view.remaining) {
    let older = existing.get('older');
    if (!older) {
      older = node('button', '', 'outline ledger-load-older');
      older.type = 'button';
      older.dataset.ledgerKey = 'older';
      older.setAttribute('aria-controls', 'transfers');
      older.addEventListener('click', () => {
        const first = list.querySelector('[data-transfer]');
        const offset = first?.getBoundingClientRect().top;
        const id = first ? Number(first.dataset.transfer) : null;
        const focused = document.activeElement === older;
        ledgerVisibleLimit += ledgerPageSize;
        renderList();
        const anchor = id && list.querySelector('[data-transfer="' + id + '"]');
        if (anchor && offset !== undefined) {
          window.scrollBy(0, anchor.getBoundingClientRect().top - offset);
          if (focused) anchor.focus({ preventScroll: true });
        }
      });
    }
    older.textContent = 'نمایش حواله‌های قدیمی‌تر (' + number.format(view.remaining) + ')';
    desired.push(older);
  }
  let day;
  for (const transfer of view.entries) {
    const nextDay = dayKey.format(new Date(transfer.created));
    if (nextDay !== day) {
      const key = 'day:' + nextDay;
      const divider = existing.get(key) || dateDivider(transfer.created);
      divider.dataset.ledgerKey = key;
      desired.push(divider);
      day = nextDay;
    }
    const key = 'transfer:' + transfer.id;
    const signature = JSON.stringify(transfer);
    let card = existing.get(key);
    if (!card || ledgerRowSignatures.get(card) !== signature) {
      card = createLedgerCard(transfer);
      card.dataset.ledgerKey = key;
      ledgerRowSignatures.set(card, signature);
    }
    desired.push(card);
  }
  const active = document.activeElement;
  const activeRow = active?.closest('#transfers [data-transfer]');
  const activeId = activeRow?.dataset.transfer;
  reconcileLedgerNodes(list, desired);
  if (activeId && !active.isConnected) {
    const row = list.querySelector('[data-transfer="' + activeId + '"]');
    const target = active.matches('.thread-link') ? row?.querySelector('.thread-link') : row;
    target?.focus({ preventScroll: true });
  }
}

function matchesLedgerFilter(transfer) {
  if (!ledgerFilters.size) return true;
  if (transfer.system_registered && ledgerFilters.has('registered')) return true;
  const closed = Boolean(transfer.heart_closed);
  if (closed && ledgerFilters.has('closed')) return true;
  const difference = deposited(transfer) - BigInt(transfer.amount);
  return (ledgerFilters.has('remaining') && !closed && difference < 0n)
    || (ledgerFilters.has('shortage') && closed && difference < 0n)
    || (ledgerFilters.has('excess') && difference > 0n);
}

function receiptMessage(receipt, { highlightAmount, highlightDescription } = {}) {
  const info = node('div');
  const amount = node('strong');
  const value = money(receipt.amount);
  amount.append(highlightAmount ? node('mark', value, 'transfer-search-match') : value);
  info.append(node('span', receipt.author, 'message-label'), amount);
  if (receipt.note) info.append(node('p', receipt.note));
  if (receipt.tracking_code) {
    const description = node('p', undefined, 'receipt-description');
    description.dir = 'auto';
    description.append(highlightDescription
      ? node('mark', receipt.tracking_code, 'transfer-search-match')
      : receipt.tracking_code);
    info.append(description);
  }
  const message = node('div', undefined, 'receipt-message');
  message.append(info, node('small', time.format(new Date(receipt.created))));
  return message;
}

const receiptSort = $('#receipt-sort');

const registrationSaving = new Set();

function setRegistrationBusy(transferId, busy) {
  if (busy) registrationSaving.add(transferId);
  else registrationSaving.delete(transferId);
  if (workspacePath !== '/' || selected !== transferId) return;
  const conversation = $('#conversation');
  for (const control of conversation.querySelectorAll('.system-registration, .receipt-registration-boundary, .registration-marker-delete')) {
    control.disabled = busy || (control.classList.contains('system-registration')
      && !conversation.querySelector('[data-receipt]'));
  }
}

async function mutateRegistration(transferId, data) {
  if (registrationSaving.has(transferId)) throw new Error('در حال ذخیرهٔ نشان قبلی…');
  const sequence = detailRefreshSequence;
  const previousFocus = document.activeElement;
  const restoreFocus = desktopKeyboard && previousFocus?.matches('.system-registration, .receipt-registration-boundary');
  setRegistrationBusy(transferId, true);
  try {
    const result = await api('transfers/' + transferId + '/system-registration', data, 'PATCH');
    if (workspacePath !== '/' || selected !== transferId || navigation) return;
    if (sequence !== detailRefreshSequence || !result.transfer) {
      // A concurrent edit or an older server may require a fresh authoritative snapshot.
      await refreshSavedDetail(transferId);
    } else {
      ++detailRefreshSequence;
      try {
        applyRegistrationUpdate(result.transfer);
      } catch {
        // The write succeeded; recover the screen without repeating it.
        await refreshSavedDetail(transferId);
      }
    }
  } finally {
    setRegistrationBusy(transferId, false);
    if (restoreFocus && workspacePath === '/' && selected === transferId && !navigation
        && (document.activeElement === document.body || document.activeElement === previousFocus)) {
      const row = $('#conversation .receipt-thread [data-receipt="' + Number(data.throughReceiptId) + '"]');
      const marker = row?.nextElementSibling?.matches('.registration-marker-row') ? row.nextElementSibling.querySelector('.receipt-registration-boundary') : null;
      (marker ?? $('.system-registration'))?.focus({ preventScroll: true });
    }
  }
}

async function saveRegistration(transfer, position, moveCheckpointId) {
  if (registrationSaving.has(transfer.id) || selected !== transfer.id || workspacePath !== '/') return;
  const chronological = transfer.receipts.toSorted(byRegistration);
  if (!Number.isInteger(position) || position < 0 || position > chronological.length) return;
  const latest = chronological.findLastIndex(receipt => receipt.registration_checkpoint) + 1;
  const removesMarker = position < latest && (moveCheckpointId === undefined || position === 0
    || Boolean(chronological[position - 1]?.registration_checkpoint));
  if (removesMarker) {
    if (!await confirmStatusChange('لغو ثبت در سیستم',
      'وضعیت ثبت فیش‌های این مرحله تغییر می‌کند. هیچ فیش یا حواله‌ای حذف نمی‌شود.', 'تأیید لغو ثبت')) return;
    if (registrationSaving.has(transfer.id) || selected !== transfer.id || workspacePath !== '/') return;
  }
  try {
    await mutateRegistration(transfer.id, {
      registered: position > 0,
      throughReceiptId: position > 0 ? chronological[position - 1].id : null,
      receiptIds: chronological.map(receipt => receipt.id),
      moveCheckpointId,
    });
  } catch (issue) {
    if (issue.name !== 'AbortError') notify(issue.message);
  }
}

// A long press enters drag mode; a regular tap keeps its original action.
// Only the guide moves until release, so cancelling never changes stored data.
function setupRegistrationDrag(control, transfer, startingPosition, moveCheckpointId, chronological = transfer.receipts.toSorted(byRegistration), checkpoints = chronological.flatMap((receipt, index) => receipt.registration_checkpoint ? [index + 1] : [])) {
  const index = checkpoints.indexOf(startingPosition);
  const previous = index >= 0 ? (checkpoints[index - 1] ?? 0) : (checkpoints.at(-1) ?? 0);
  const next = moveCheckpointId === undefined ? undefined : checkpoints[index + 1];
  const min = moveCheckpointId === undefined ? (checkpoints.at(-1) ?? 0) : previous + (next !== undefined ? 1 : 0);
  control.disabled = registrationSaving.has(transfer.id) || !transfer.receipts.length;
  const max = next === undefined ? chronological.length : next - 1;
  const clamp = position => Math.max(min, Math.min(max, position));
  control.classList.toggle('registration-draggable', receiptSort.value === 'date' && transfer.receipts.length > 0);
  let gesture = null;
  let suppressUntil = 0;
  let frame = 0;
  let hold = 0;
  let guide = null;
  const canDrag = () => receiptSort.value === 'date' && transfer.receipts.length > 0 && !control.disabled
    && !registrationSaving.has(transfer.id) && selected === transfer.id && workspacePath === '/';

  function cleanup() {
    clearTimeout(hold);
    cancelAnimationFrame(frame);
    frame = 0;
    guide?.remove();
    guide = null;
    control.classList.remove('registration-dragging');
    gesture = null;
  }

  function hitPosition(rows, y) {
    let low = 0, high = rows.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      const rect = rows[mid].getBoundingClientRect();
      if (y < (rect.top + rect.bottom) / 2) high = mid;
      else low = mid + 1;
    }
    return clamp(low);
  }

  function queueDraw() {
    if (!frame) frame = requestAnimationFrame(draw);
  }

  function draw() {
    frame = 0;
    if (!gesture?.active) return;
    if (!control.isConnected || !canDrag() || document.visibilityState === 'hidden') {
      cleanup();
      return;
    }
    const thread = gesture.thread;
    const rows = gesture.rows;
    if (!thread?.isConnected || !rows.length) { cleanup(); return; }
    const viewport = window.visualViewport;
    const top = Math.max(viewport?.offsetTop ?? 0, $('#detail .thread-header').getBoundingClientRect().bottom);
    const bottom = (viewport?.offsetTop ?? 0) + (viewport?.height ?? window.innerHeight);
    const form = $('#conversation .receipt-form');
    const formTop = form && !form.hidden ? form.getBoundingClientRect().top : bottom;
    const floor = Math.max(top + 50, Math.min(bottom - 35, formTop));
    const y = gesture.y;
    const before = window.scrollY;
    if (gesture.moved) {
      if (y < top + 60) window.scrollBy(0, -Math.min(18, Math.ceil((top + 60 - y) / 4)));
      else if (y > floor - 60) window.scrollBy(0, Math.min(18, Math.ceil((y - floor + 60) / 4)));
    }
    const position = hitPosition(rows, y);
    const rect = rows[position ? position - 1 : 0].getBoundingClientRect();
    const location = position ? rect.bottom + 4 : rect.top - 4;
    const bounds = thread.getBoundingClientRect();
    guide.style.left = bounds.left + 'px';
    guide.style.width = bounds.width + 'px';
    guide.style.top = Math.min(floor - 12, Math.max(top + 12, location)) + 'px';
    if (gesture.position !== position || !guide.textContent) {
      guide.textContent = position ? 'ثبت تا اینجا · ' + number.format(position) + ' فیش' : 'هیچ فیشی ثبت نشده';
    }
    gesture.position = position;
    if (window.scrollY !== before) queueDraw();
  }

  function startDrag() {
    if (!gesture || !canDrag()) return;
    gesture.thread = $('#conversation .receipt-thread');
    gesture.rows = [...gesture.thread.querySelectorAll(':scope > [data-receipt]')];
    gesture.active = true;
    control.classList.add('registration-dragging');
    guide = node('div', undefined, 'registration-drag-guide');
    guide.setAttribute('aria-hidden', 'true');
    document.body.append(guide);
    queueDraw();
  }

  control.addEventListener('pointerdown', event => {
    // Don't collapse the amount keypad before the tap or long press completes.
    if (event.button === 0 && mobileReceiptView.matches && document.activeElement?.matches('.receipt-form input')) {
      event.preventDefault();
    }
    if (!canDrag() || event.button !== 0 || !event.isPrimary) return;
    gesture = { id: event.pointerId, x: event.clientX, startY: event.clientY, y: event.clientY,
      position: startingPosition, active: false, moved: false };
    control.setPointerCapture(event.pointerId);
    gesture.direct = event.pointerType === 'mouse' || Boolean(event.target.closest?.('.registration-grip'));
    if (!gesture.direct) hold = setTimeout(startDrag, 180);
  });
  control.addEventListener('pointermove', event => {
    if (!gesture || event.pointerId !== gesture.id) return;
    gesture.y = event.clientY;
    if (Math.hypot(event.clientX - gesture.x, event.clientY - gesture.startY) > (gesture.direct ? 4 : 10)) {
      gesture.moved = true;
      if (!gesture.active) {
        clearTimeout(hold);
        if (gesture.direct) startDrag();
      }
    }
    if (gesture.active) {
      event.preventDefault();
      queueDraw();
    }
  });
  control.addEventListener('pointerup', event => {
    if (!gesture || event.pointerId !== gesture.id) return;
    const { active, moved } = gesture;
    let position = gesture.position;
    const shouldSave = active && moved && control.isConnected && canDrag();
    if (shouldSave) position = hitPosition(gesture.rows, event.clientY);
    if (active || moved) suppressUntil = performance.now() + 700;
    cleanup();
    if (control.hasPointerCapture(event.pointerId)) control.releasePointerCapture(event.pointerId);
    if (shouldSave && (position !== startingPosition || moveCheckpointId === undefined)) saveRegistration(transfer, position, moveCheckpointId);
  });
  for (const type of ['pointercancel', 'lostpointercapture']) {
    control.addEventListener(type, () => {
      if (gesture) suppressUntil = performance.now() + 700;
      cleanup();
    });
  }
  control.addEventListener('contextmenu', event => {
    if (canDrag()) event.preventDefault();
  });
  control.addEventListener('click', event => {
    if (performance.now() < suppressUntil) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  }, true);
  control.addEventListener('keydown', event => {
    if (!canDrag() || !['ArrowUp', 'ArrowDown'].includes(event.key)) return;
    event.preventDefault();
    const position = clamp(startingPosition + (event.key === 'ArrowUp' ? -1 : 1));
    if (position !== startingPosition) saveRegistration(transfer, position, moveCheckpointId);
  });
}

function registrationDeleteButton(transfer, receipt) {
  const button = node('button', '×', 'registration-marker-delete');
  button.type = 'button';
  button.title = 'حذف نشان ثبت در سیستم';
  button.setAttribute('aria-label', 'حذف نشان ثبت در سیستم بعد از فیش ' + money(receipt.amount));
  button.disabled = registrationSaving.has(transfer.id);
  button.addEventListener('pointerdown', event => event.stopPropagation());
  button.addEventListener('contextmenu', event => {
    event.preventDefault();
    event.stopPropagation();
  });
  button.addEventListener('click', event => {
    event.stopPropagation();
    if (selected !== transfer.id || workspacePath !== '/' || registrationSaving.has(transfer.id)) return;
    const ordered = transfer.receipts.toSorted(byRegistration);
    const position = ordered.findIndex(item => item.id === receipt.id && item.registration_checkpoint);
    if (position < 0) return;
    deleting = { resource: 'registration-checkpoint', transferId: transfer.id, receiptId: receipt.id,
      receiptIds: ordered.map(item => item.id) };
    $('#delete-title').textContent = 'حذف نشان ثبت در سیستم';
    $('#confirm-delete').textContent = 'حذف نشان';
    $('#delete-description').textContent = ordered[position + 1]?.system_registered
      ? 'فقط این نشان حذف می‌شود و ثبت فیش‌ها تا نشان بعدی باقی می‌ماند.'
      : 'وضعیت ثبت فیش‌های این مرحله لغو می‌شود. هیچ فیش یا حواله‌ای حذف نمی‌شود.';
    $('#delete-dialog').showModal();
  });
  return button;
}

// Keep receipt elements, selection and text intact; only rebuild registration decorations.
function paintReceiptRegistration(thread, transfer) {
  const byAmount = receiptSort.value !== 'date';
  const chronological = transfer.receipts.toSorted(byRegistration);
  const firstPending = chronological.findIndex(receipt => !receipt.system_registered);
  const confirmedCount = firstPending < 0 ? chronological.length : firstPending;
  const checkpoints = new Map(chronological.flatMap((receipt, index) =>
    receipt.registration_checkpoint ? [[receipt.id, index + 1]] : []));
  const positions = [...checkpoints.values()];
  const hasGaps = chronological.slice(confirmedCount).some(receipt => receipt.system_registered);
  const individual = byAmount || hasGaps;
  const receipts = new Map(transfer.receipts.map(receipt => [receipt.id, receipt]));
  for (const old of thread.querySelectorAll('.registration-marker-row, .registration-label-with-delete, .receipt-registration-label')) old.remove();
  for (const entry of thread.querySelectorAll(':scope > [data-receipt]')) {
    const receipt = receipts.get(Number(entry.dataset.receipt));
    if (!receipt) continue;
    if (individual && receipt.system_registered) {
      const label = node('span', receipt.registration_checkpoint && byAmount
        ? '✓ نشان ثبت در سیستم (ترتیب زمانی)' : '✓ ثبت‌شده در سیستم', 'receipt-registration-label');
      if (byAmount && receipt.registration_checkpoint) {
        const group = node('div', undefined, 'registration-label-with-delete');
        group.append(label, registrationDeleteButton(transfer, receipt));
        entry.querySelector('.receipt-date')?.before(group);
      } else if (byAmount) entry.querySelector('.receipt-date')?.before(label);
      else entry.append(label);
    }
    if (byAmount || !checkpoints.has(receipt.id)) continue;
    const marker = node('button', undefined, 'receipt-registration-boundary');
    marker.type = 'button';
    marker.title = hasGaps ? 'پایان یک بخش ثبت‌شده' : 'برای جابه‌جایی نشان، بکشید';
    marker.append(node('span', hasGaps ? '✓ پایان بخش ثبت‌شده در سیستم' : '✓ تا اینجا در سیستم ثبت شده'), node('span', '⋮⋮', 'registration-grip'));
    marker.lastChild.setAttribute('aria-hidden', 'true');
    if (!hasGaps) setupRegistrationDrag(marker, transfer, checkpoints.get(receipt.id), receipt.id, chronological, positions);
    marker.disabled = registrationSaving.has(transfer.id);
    marker.addEventListener('click', () => notify(hasGaps ? 'این نشان پایان بخش ثبت‌شده است.' : 'برای جابه‌جایی نشان ثبت، آن را بین فیش‌ها بکشید.'));
    const group = node('div', undefined, 'registration-marker-row');
    group.append(marker, registrationDeleteButton(transfer, receipt));
    entry.after(group);
  }
}

function receiptThread(transfer) {
  const thread = node('div', undefined, 'receipt-thread');
  const byAmount = receiptSort.value !== 'date';
  const row = receipt => {
    const entry = node('div', undefined, 'receipt');
    entry.dataset.receipt = receipt.id;
    if (receipt.canEdit) {
      entry.tabIndex = 0;
      entry.setAttribute('aria-keyshortcuts', 'Shift+F10 ContextMenu ArrowUp ArrowDown Enter Delete');
    }
    entry.append(receiptMessage(receipt));
    if (receipt.canEdit && receiptSelectionTransfer === transfer.id) {
      const checkbox = node('input', undefined, 'receipt-select-checkbox');
      checkbox.type = 'checkbox';
      checkbox.checked = receiptSelectionIds.has(receipt.id);
      checkbox.setAttribute('aria-label', 'انتخاب فیش ' + money(receipt.amount));
      entry.tabIndex = -1;
      entry.removeAttribute('aria-keyshortcuts');
      entry.classList.add('receipt-selectable');
      entry.classList.toggle('receipt-selected', checkbox.checked);
      entry.append(checkbox);
      checkbox.addEventListener('change', () => toggleReceiptSelection(receipt.id, checkbox.checked));
      entry.addEventListener('click', event => {
        if (event.target !== checkbox) toggleReceiptSelection(receipt.id, !receiptSelectionIds.has(receipt.id));
      });
    }
    if (byAmount) {
      const date = node('div', undefined, 'receipt-date');
      date.append(pairedDates(new Date(receipt.created), dayLabel));
      entry.append(date);
    }
    return entry;
  };
  if (byAmount) {
    thread.append(...receiptDisplayOrder(transfer.receipts, receiptSort.value).map(row));
  } else {
    thread.append(datedEntries(transfer.receipts, row, dayKey.format(new Date(transfer.created))));
  }
  paintReceiptRegistration(thread, transfer);
  return thread;
}

receiptSort.addEventListener('change', () => {
  const transfer = transfers.find(item => item.id === selected);
  if (transfer) {
    $('#conversation .receipt-thread')?.replaceWith(receiptThread(transfer));
    $('.system-registration')?.classList.toggle('registration-draggable', receiptSort.value === 'date' && transfer.receipts.length > 0);
  }
});

function createRegistrationControl(transfer) {
  const registration = node('button', undefined, 'system-registration');
  const mark = node('span', transfer.system_registered ? '✓' : '', 'system-registration-mark');
  mark.setAttribute('aria-hidden', 'true');
  const previousRegistration = transfer.receipts.some(receipt => receipt.system_registered);
  registration.append(mark, node('span', transfer.system_registered ? 'ثبت‌شده در سیستم'
    : previousRegistration ? 'ثبت فیش‌های جدید در سیستم' : 'ثبت در سیستم'));
  registration.type = 'button';
  registration.setAttribute('aria-pressed', String(Boolean(transfer.system_registered)));
  registration.title = transfer.system_registered ? 'لغو آخرین مرحله ثبت در سیستم؛ نشان‌های قبلی حفظ می‌شوند'
    : previousRegistration ? 'ثبت فیش‌های جدید در سیستم؛ نشان قبلی تا زمان تأیید باقی می‌ماند'
    : 'تأیید ثبت همهٔ فیش‌ها در سیستم';
  registration.disabled = !transfer.receipts.length;
  if (!transfer.receipts.length) registration.title = 'ابتدا حداقل یک فیش ثبت کنید';
  const grip = node('span', '⋮⋮', 'registration-grip');
  grip.setAttribute('aria-hidden', 'true');
  registration.append(grip);
  const ordered = transfer.receipts.toSorted(byRegistration);
  const checkpoints = ordered.flatMap((receipt, index) => receipt.registration_checkpoint ? [index + 1] : []);
  const latestCheckpoint = checkpoints.at(-1);
  setupRegistrationDrag(registration, transfer, transfer.receipts.length,
    transfer.system_registered && latestCheckpoint ? ordered[latestCheckpoint - 1].id : undefined, ordered, checkpoints);
  registration.addEventListener('click', () => saveRegistration(transfer,
    transfer.system_registered ? (checkpoints.at(-2) ?? 0) : ordered.length));
  return registration;
}

function renderDetail() {
  if (workspacePath !== '/') return;
  const transfer = transfers.find(item => item.id === selected);
  const conversation = $('#conversation');
  $('#ledger').hidden = Boolean(transfer);
  $('#detail').hidden = !transfer;
  updateReceiptEditingLayout();
  if (!transfer) {
    resetReceiptSelection();
    updateReceiptSelection();
    conversation.replaceChildren();
    return;
  }
  if (receiptSelectionTransfer !== transfer.id) resetReceiptSelection();
  const editableIds = new Set(transfer.receipts.filter(receipt => receipt.canEdit).map(receipt => receipt.id));
  for (const id of receiptSelectionIds) if (!editableIds.has(id)) receiptSelectionIds.delete(id);
  if (!editableIds.size) resetReceiptSelection();
  $('#receipt-sort-control').hidden = transfer.receipts.length < 2;
  const existingForm = conversation.querySelector('.receipt-form');
  const focusedReceipt = desktopKeyboard && existingForm?.dataset.transferId === String(transfer.id)
    && document.activeElement?.matches('.receipt-thread > [data-receipt]') ? document.activeElement.dataset.receipt : null;
  if (existingForm?.dataset.transferId !== String(transfer.id)) receiptSort.value = 'date';
  const preview = transferPreview(transfer, { showPaid: true });
  if (transfer.canEdit) {
    const card = preview.querySelector('.original-message');
    card.dataset.transfer = transfer.id;
    card.tabIndex = 0;
    card.setAttribute('aria-keyshortcuts', 'Shift+F10 ContextMenu Delete');
  }
  const registration = createRegistrationControl(transfer);
  const messages = [dateDivider(transfer.created), preview, receiptThread(transfer), registration];
  if (existingForm?.dataset.transferId === String(transfer.id)) {
    for (const child of [...conversation.children]) {
      if (child !== existingForm) child.remove();
    }
    existingForm.before(...messages);
  } else {
    conversation.replaceChildren(...messages, createReceiptForm(transfer.id));
  }
  updateReceiptSelection();
  if (focusedReceipt && receiptSelectionTransfer !== transfer.id) {
    conversation.querySelector('[data-receipt="' + focusedReceipt + '"][tabindex="0"]')?.focus({ preventScroll: true });
  }
}

function resetReceiptSelection() {
  receiptSelectionTransfer = null;
  receiptSelectionIds.clear();
}

function selectedReceiptTotal(receipts, ids) {
  return receipts.reduce((sum, receipt) => receipt.canEdit && ids.has(receipt.id)
    ? sum + BigInt(receipt.amount) : sum, 0n);
}

function receiptDisplayOrder(receipts, sort) {
  if (sort === 'date') return receipts.toSorted(byRegistration);
  const direction = sort === 'amount-asc' ? 1 : -1;
  return receipts.toSorted((first, second) => {
    const difference = BigInt(first.amount) - BigInt(second.amount);
    if (difference === 0n) return byRegistration(first, second);
    return difference < 0n ? -direction : direction;
  });
}

function updateReceiptSelection() {
  const transfer = transfers.find(item => item.id === selected);
  const editable = transfer?.receipts.filter(item => item.canEdit) ?? [];
  const selecting = receiptSelectionTransfer !== null && receiptSelectionTransfer === selected;
  const toolbar = $('#receipt-selection-toolbar');
  toolbar.hidden = !editable.length;
  toolbar.classList.toggle('is-selecting', selecting);
  $('#receipt-select-mode').hidden = selecting;
  $('#receipt-selection-actions').hidden = !selecting;
  $('#receipt-selection-count').textContent = number.format(receiptSelectionIds.size) + ' فیش انتخاب شد';
  const total = selecting ? selectedReceiptTotal(editable, receiptSelectionIds) : 0n;
  $('#receipt-selection-total').textContent = money(total);
  $('#receipt-selection-copy').disabled = !selecting || receiptSelectionIds.size === 0;
  $('#receipt-selection-copy-items').disabled = $('#receipt-selection-copy').disabled;
  // Keep the original form and its draft intact. Hiding also prevents keyboard focus.
  const form = $('#conversation .receipt-form');
  if (form && form.hidden !== selecting) {
    if (selecting && form.contains(document.activeElement)) document.activeElement.blur();
    form.hidden = selecting;
  }
  $('#receipt-select-all').textContent = receiptSelectionIds.size === editable.length ? 'لغو انتخاب همه' : 'انتخاب همه';
  $('#receipt-delete-selected').disabled = receiptSelectionIds.size === 0;
  for (const row of $('#conversation').querySelectorAll('.receipt-selectable')) {
    const checked = receiptSelectionIds.has(Number(row.dataset.receipt));
    row.classList.toggle('receipt-selected', checked);
    row.querySelector('.receipt-select-checkbox').checked = checked;
  }
}

function toggleReceiptSelection(id, checked) {
  if (receiptSelectionTransfer !== selected) return;
  if (checked) receiptSelectionIds.add(id);
  else receiptSelectionIds.delete(id);
  updateReceiptSelection();
}

// Remember a visible receipt relative to the sticky header. Selection mode
// changes the toolbar height and the receipt rows, not the user's position.
function receiptSelectionAnchor() {
  if (window.scrollY <= 0 || (mobileReceiptView.matches
      && (nativeReceiptFieldFocused() || receiptDetail.classList.contains('receipt-text-editing')))) return null;
  const top = $('#detail .thread-header').getBoundingClientRect().bottom;
  const rows = [...$('#conversation').querySelectorAll('.receipt-thread > [data-receipt]')];
  const row = rows.find(item => item.getBoundingClientRect().bottom > top);
  if (!row || row.getBoundingClientRect().top >= window.innerHeight) return null;
  return { id: row.dataset.receipt, offset: row.getBoundingClientRect().top - top };
}

function restoreReceiptSelectionAnchor(anchor) {
  if (!anchor) return;
  const row = $('#conversation .receipt-thread > [data-receipt="' + anchor.id + '"]');
  if (!row) return;
  const top = $('#detail .thread-header').getBoundingClientRect().bottom;
  const delta = row.getBoundingClientRect().top - top - anchor.offset;
  if (Math.abs(delta) > 1) window.scrollBy(0, delta);
}

function changeReceiptSelectionMode(active, firstId = null) {
  const anchor = receiptSelectionAnchor();
  resetReceiptSelection();
  if (active && selected !== null) {
    receiptSelectionTransfer = selected;
    if (firstId !== null) receiptSelectionIds.add(firstId);
  }
  const transfer = transfers.find(item => item.id === selected);
  if (transfer) $('#conversation .receipt-thread')?.replaceWith(receiptThread(transfer));
  updateReceiptSelection();
  restoreReceiptSelectionAnchor(anchor);
}

$('#receipt-select-mode').addEventListener('click', () => changeReceiptSelectionMode(true));
$('#receipt-selection-cancel').addEventListener('click', () => changeReceiptSelectionMode(false));
$('#receipt-select-all').addEventListener('click', () => {
  const editable = transfers.find(item => item.id === selected)?.receipts.filter(item => item.canEdit) ?? [];
  const allSelected = receiptSelectionIds.size === editable.length;
  receiptSelectionIds.clear();
  if (!allSelected) for (const receipt of editable) receiptSelectionIds.add(receipt.id);
  updateReceiptSelection();
});
$('#receipt-selection-copy').addEventListener('click', () => {
  if (receiptSelectionTransfer !== selected || !receiptSelectionIds.size) return;
  const transfer = transfers.find(item => item.id === selected);
  if (transfer) copyMillionTomanAmount(selectedReceiptTotal(transfer.receipts, receiptSelectionIds));
});
$('#receipt-selection-copy-items').addEventListener('click', () => {
  if (receiptSelectionTransfer !== selected || !receiptSelectionIds.size) return;
  const transfer = transfers.find(item => item.id === selected);
  if (!transfer) return;
  const receipts = receiptDisplayOrder(transfer.receipts.filter(receipt =>
    receipt.canEdit && receiptSelectionIds.has(receipt.id)), receiptSort.value);
  if (!receipts.length) return;
  const total = selectedReceiptTotal(receipts, receiptSelectionIds);
  const value = receipts.length === 1 ? millionTomanAmount(total)
    : dailyReceiptExpression(receipts.map(receipt => ({ receipt })), total);
  copyAmountText(value, 'فیش‌ها کپی شدند.');
});
$('#receipt-delete-selected').addEventListener('click', () => {
  if (!receiptSelectionIds.size || receiptSelectionTransfer !== selected) return;
  deleting = { resource: 'receipt-batch', transferId: selected, ids: [...receiptSelectionIds] };
  const title = 'حذف ' + number.format(deleting.ids.length) + ' فیش';
  $('#delete-title').textContent = title;
  $('#confirm-delete').textContent = title;
  $('#delete-description').textContent = 'فیش‌های انتخاب‌شده حذف می‌شوند و جمع و وضعیت ثبت در سیستم دوباره محاسبه می‌شود.';
  $('#delete-dialog').showModal();
});
$('#conversation').addEventListener('click', event => {
  if (!event.ctrlKey || receiptSelectionTransfer !== null) return;
  const row = event.target.closest('.receipt-thread > [data-receipt]');
  if (!row || !messageAction(row)) return;
  event.preventDefault();
  changeReceiptSelectionMode(true, Number(row.dataset.receipt));
});


function createReceiptForm(transferId) {
  const form = node('form', undefined, 'receipt-form');
  form.dataset.transferId = transferId;
  form.autocomplete = 'off';
  const input = node('input');
  input.name = 'amount';
  input.autocomplete = 'off';
  const receiptAmount = receiptEditForm.elements.amount;
  input.inputMode = 'decimal';
  input.enterKeyHint = 'next';
  input.pattern = receiptAmount.pattern;
  input.title = receiptAmount.title;
  input.maxLength = receiptAmount.maxLength;
  input.required = true;
  input.placeholder = desktopKeyboard && !useAmountKeypad ? 'مبلغ فیش — کلید Ctrl' : 'مبلغ فیش (مثلاً ۱۲۵.۵۰۰)';
  if (desktopKeyboard && !useAmountKeypad) input.title += ' — کلید Ctrl برای ورود به مبلغ فیش';
  input.setAttribute('aria-label', 'مبلغ فیش (میلیون تومان)');
  const description = node('input');
  description.name = 'trackingCode';
  description.enterKeyHint = 'done';
  description.dir = 'auto';
  description.maxLength = 100;
  description.autocomplete = 'off';
  description.placeholder = desktopKeyboard ? 'توضیحات (اختیاری) — کلید \u2066Tab\u2069' : 'توضیحات (اختیاری)';
  if (desktopKeyboard) description.classList.add('receipt-description-shortcut');
  description.setAttribute('aria-label', 'توضیحات (اختیاری)');
  const amountEntry = node('div', undefined, 'amount-entry');
  const controls = node('div', undefined, 'amount-controls');
  controls.append(input);
  amountEntry.append(controls);
  const submit = node('button', 'ثبت فیش', 'primary');
  submit.type = 'submit';
  if (useAmountKeypad) {
    amountEntry.append(description);
    form.append(amountEntry, submit);
  } else {
    form.append(amountEntry, description, submit);
  }
  setupAmountFormatting(input);
  setupAmountKeypad(input);
  form.addEventListener('keydown', event => {
    if (!desktopKeyboard || form.hidden || event.defaultPrevented || event.isComposing
        || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey
        || !['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
    const fields = [input, description, submit];
    const index = fields.indexOf(event.target);
    if (index < 0) return;
    // The form is RTL: the amount is on the right, the submit button on the left.
    event.preventDefault();
    const next = fields[index + (event.key === 'ArrowLeft' ? 1 : -1)];
    if (next && !next.disabled) next.focus({ preventScroll: true });
  });
  form.addEventListener('keydown', event => {
    if (event.key !== 'Enter' || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (event.target !== input && event.target !== description) return;
    event.preventDefault();
    if (event.repeat || submit.disabled) return;
    if (event.target === input && !desktopKeyboard) description.focus({ preventScroll: true });
    else form.requestSubmit(submit);
  });
  form.addEventListener('focusin', event => {
    if (!mobileReceiptView.matches && event.target === input) scheduleReceiptRegistrationReveal();
  });
  form.addEventListener('submit', event => {
    if (!form.hidden) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  }, { capture: true });
  bindForm(form, data => api('transfers/' + transferId + '/receipts?snapshot=1', data), async result => {
    if (form.isConnected && !form.hidden && workspacePath === '/' && selected === transferId) input.focus({ preventScroll: true });
    await refreshSavedDetail(transferId, result.transfer);
    if (form.isConnected) scheduleReceiptRegistrationReveal();
  });
  return form;
}

const receiptDetail = $('#detail');
const receiptViewport = window.visualViewport;
const mobileReceiptView = window.matchMedia('(max-width: 680px), (max-width: 1000px) and (pointer: coarse)');
let receiptViewportFrame;
let receiptRevealFrame;

function nativeReceiptFieldFocused() {
  return receiptDetail.contains(document.activeElement)
    && document.activeElement.matches('.receipt-form input:not([inputmode="none"])');
}

function scheduleReceiptRegistrationReveal() {
  if (receiptRevealFrame !== undefined) return;
  receiptRevealFrame = requestAnimationFrame(() => {
    receiptRevealFrame = undefined;
    revealReceiptRegistration();
  });
}

function revealReceiptRegistration() {
  // Safari must be the only component scrolling the document while a native
  // keyboard is open. Moving a sticky form at the same time causes oscillation.
  if (receiptDetail.hidden || (mobileReceiptView.matches
      && (nativeReceiptFieldFocused() || receiptDetail.classList.contains('receipt-text-editing')))) return;
  const registration = receiptDetail.querySelector('.system-registration');
  const form = receiptDetail.querySelector('.receipt-form');
  if (!registration || !form || form.hidden) return;
  // Reveal the action below the latest receipt, not just the receipt itself.
  // The sticky form (and on mobile the expanded keypad) otherwise covers the action.
  const overlap = registration.getBoundingClientRect().bottom + 10 - form.getBoundingClientRect().top;
  if (overlap > 0) window.scrollBy(0, Math.ceil(overlap));
}

function updateReceiptEditingLayout() {
  const wasEditing = receiptDetail.classList.contains('receipt-text-editing');
  // Ignore offsetTop, which changes as Safari pans the focused field into view.
  const keyboardVisible = receiptViewport
    && document.documentElement.clientHeight - receiptViewport.height > 100
    && Math.abs(receiptViewport.scale - 1) < 0.02;
  const editing = !receiptDetail.hidden && mobileReceiptView.matches
    && (nativeReceiptFieldFocused() || (wasEditing && keyboardVisible));
  receiptDetail.classList.toggle('receipt-text-editing', Boolean(editing));
  // The custom keypad can open before the native keyboard has finished closing.
  // Reveal its registration action once, only after the viewport is stable.
  if (wasEditing && !editing && !receiptDetail.hidden
      && document.activeElement?.matches('.receipt-form input[inputmode="none"]')) scheduleReceiptRegistrationReveal();
}

function queueReceiptEditingLayout() {
  if (receiptViewportFrame !== undefined) return;
  receiptViewportFrame = requestAnimationFrame(() => {
    receiptViewportFrame = undefined;
    updateReceiptEditingLayout();
  });
}

receiptViewport?.addEventListener('resize', queueReceiptEditingLayout);
mobileReceiptView.addEventListener('change', updateReceiptEditingLayout);
receiptDetail.addEventListener('focusin', updateReceiptEditingLayout);
receiptDetail.addEventListener('focusout', queueReceiptEditingLayout);

async function loadTransfers(signal) {
  ++detailRefreshSequence;
  transfers = await getPageData('transfers', signal);
  renderList();
  if (!signal) renderDetail();
}

// The detailed screen needs only its own transfer after a successful mutation.
// The full ledger is still loaded on navigation, so reports and other shops'
// records never depend on a partial response.
async function refreshDetailTransfer(transferId) {
  if (workspacePath !== '/' || navigation) return;
  if (selected === null) return loadTransfers();
  if (selected !== transferId) return;
  const sequence = ++detailRefreshSequence;
  const updated = await getPageData('transfers/' + transferId);
  if (sequence !== detailRefreshSequence || workspacePath !== '/' || navigation || selected !== transferId) return;
  const index = transfers.findIndex(item => item.id === transferId);
  if (index < 0) return;
  transfers[index] = updated;
  renderDetail();
}

function registrationOnlyChanged(before, after) {
  const withoutStatus = (key, value) => ['system_registered', 'registration_checkpoint'].includes(key) ? undefined : value;
  return JSON.stringify(before, withoutStatus) === JSON.stringify(after, withoutStatus);
}

function applyRegistrationUpdate(updated) {
  const current = transfers.find(transfer => transfer.id === updated.id);
  if (!current) return;
  const statusOnly = registrationOnlyChanged(current, updated);
  Object.assign(current, updated);
  const thread = $('#conversation .receipt-thread');
  if (!thread || !statusOnly) { renderDetail(); return; }
  const editing = nativeReceiptFieldFocused() || (mobileReceiptView.matches
    && (document.activeElement?.matches('.receipt-form input') || receiptDetail.classList.contains('receipt-text-editing')));
  const top = $('#detail .thread-header').getBoundingClientRect().bottom;
  const anchor = !editing && [...thread.querySelectorAll(':scope > [data-receipt]')]
    .find(row => row.getBoundingClientRect().bottom > top);
  const anchorTop = anchor ? anchor.getBoundingClientRect().top : 0;
  const card = $('#conversation .original-message');
  card.classList.toggle('is-system-registered', Boolean(current.system_registered));
  const message = card.querySelector('.transfer-message');
  const label = message.querySelector('.system-registered-label');
  if (current.system_registered && !label) {
    message.querySelector('.transfer-progress').before(node('span', '✓ ثبت‌شده در سیستم', 'system-registered-label'));
  } else if (!current.system_registered) label?.remove();
  paintReceiptRegistration(thread, current);
  $('.system-registration').replaceWith(createRegistrationControl(current));
  if (anchor?.isConnected && !nativeReceiptFieldFocused()) {
    const delta = anchor.getBoundingClientRect().top - anchorTop;
    if (Math.abs(delta) > 1) window.scrollBy(0, delta);
  }
}

async function refreshSavedDetail(transferId, confirmedTransfer = null) {
  try {
    if (confirmedTransfer?.id === transferId && workspacePath === '/' && !navigation && selected === transferId) {
      ++detailRefreshSequence;
      transfers = mergeLiveTransfers(transfers, new Map([[transferId, confirmedTransfer]]));
      renderDetail();
    } else await refreshDetailTransfer(transferId);
  } catch (issue) {
    if (issue.name !== 'AbortError' && issue.status !== 401) {
      notify('تغییر ذخیره شد، اما دریافت اطلاعات جدید ناموفق بود. حواله را دوباره باز کنید.');
    }
  }
}


async function loadUsers(signal) {
  users = await getPageData('users', signal);
  renderUsers();
}

function renderUsers() {
  const query = contactKey($('#user-search').value);
  const matches = users.filter(user => contactKey(user.name).includes(query) || user.username.includes(query));
  $('#user-list').replaceChildren(...matches.map(user => {
    const row = node('li', undefined, 'person');
    row.dataset.userId = String(user.id);
    const identity = node('div', undefined, 'person-identity');
    const admin = user.role === 'admin';
    const avatar = node('span', Array.from(user.name)[0], 'person-avatar');
    avatar.setAttribute('aria-hidden', 'true');
    const name = node('strong', user.name);
    name.dir = 'auto';
    const username = node('bdi', user.username);
    username.dir = 'ltr';
    const details = node('div', undefined, 'person-name');
    details.append(name, username);
    identity.append(avatar, details);
    row.append(identity, node('span', admin ? 'ادمین' : 'حسابدار', 'person-role' + (admin ? ' admin-role' : '')));
    if (!admin) {
      const controls = node('div', undefined, 'person-controls');
      for (const [label, action] of [
        ['ویرایش', () => openUserDialog('edit', user)],
        ['تغییر رمز', () => openUserDialog('password', user)],
        ['حذف', () => confirmAccountantDelete(user)],
      ]) {
        const button = node('button', label, label === 'حذف' ? 'outline danger-text' : 'outline');
        button.type = 'button';
        button.dataset.userAction = label;
        button.setAttribute('aria-label', label + ' حسابدار ' + user.name);
        button.addEventListener('click', action);
        controls.append(button);
      }
      row.append(controls);
    }
    return row;
  }));
  const empty = $('#users-empty');
  empty.hidden = query ? matches.length > 0 : users.some(user => user.role === 'accountant');
  empty.textContent = query ? 'حسابی با این نام پیدا نشد.' : 'هنوز حسابداری اضافه نشده است.';
}

function contactByCode(search) {
  const code = normalizeDigits(search.trim());
  return /^\d+$/.test(code) ? contacts.find(contact => contact.accountingCode === code) : undefined;
}

function contactMatches(search, byCode = false, wordPrefixes = false) {
  const contact = byCode && contactByCode(search);
  if (contact) return [contact];
  if (wordPrefixes) {
    const query = contactKey(normalizeDigits(search));
    return contacts.filter(contact => wordPrefixMatch(contactKey(normalizeDigits(contact.name)), query));
  }
  const query = contactKey(search);
  return contacts.filter(contact => contactKey(contact.name).includes(query));
}

function renderContactResults(list, search, render, byCode = false, wordPrefixes = false) {
  const results = contactMatches(search, byCode, wordPrefixes);
  const empty = search.trim() ? 'مخاطبی پیدا نشد.' : 'هنوز مخاطبی ثبت نشده است.';
  list.replaceChildren(...(results.length ? results.map(render) : [node('p', empty, 'contact-empty')]));
}

function renderContacts() {
  const list = $('#contact-list');
  const focused = document.activeElement;
  const focusedId = focused?.closest?.('.contact-row')?.dataset.contactId;
  const focusedAction = focused?.dataset?.contactAction;
  renderContactResults(list, $('#contact-search').value, contact => {
    const row = node('div', undefined, 'contact-row');
    row.dataset.contactId = String(contact.id);
    if (desktopKeyboard) {
      row.tabIndex = -1;
      row.setAttribute('role', 'group');
      row.setAttribute('aria-label', contact.name);
    }
    const name = node('strong', contact.name);
    name.dir = 'auto';
    const identity = node('div', undefined, 'contact-identity');
    identity.append(name);
    if (contact.accountingCode) {
      const code = node('small', 'کد حسابداری ');
      code.append(node('bdi', contact.accountingCode));
      identity.append(code);
    }
    const actions = node('div', undefined, 'contact-actions');
    const edit = node('button', 'ویرایش', 'outline');
    edit.type = 'button';
    edit.dataset.contactAction = 'edit';
    edit.setAttribute('aria-label', 'ویرایش ' + contact.name);
    edit.addEventListener('click', () => openContactForm(contact));
    const remove = node('button', 'حذف', 'outline danger-text');
    remove.type = 'button';
    remove.dataset.contactAction = 'delete';
    remove.setAttribute('aria-label', 'حذف ' + contact.name);
    remove.addEventListener('click', () => {
      deletingContact = contact.id;
      $('#contact-delete-message').textContent = 'مخاطب «' + contact.name + '» حذف شود؟';
      $('#contact-delete-dialog').showModal();
    });
    actions.append(edit, remove);
    row.append(identity, actions);
    return row;
  });
  // A live update must not lose the keyboard's selected contact.
  if (desktopKeyboard && focusedId && !list.contains(focused)) {
    const row = [...list.querySelectorAll('.contact-row')].find(item => item.dataset.contactId === focusedId);
    const control = focusedAction && row?.querySelector('[data-contact-action="' + focusedAction + '"]');
    (control || row || $('#contact-search')).focus({ preventScroll: true });
  }
}

async function loadContacts(signal, renderDirectory = workspacePath === '/contacts') {
  contacts = (await getPageData('contacts', signal)).toSorted((first, second) => first.name.localeCompare(second.name, 'fa-IR'));
  if (renderDirectory) renderContacts();
  for (const suggestions of partySuggestions) suggestions.refresh();
  for (const suggestions of backupPartySuggestions) suggestions.refresh();
  for (const suggestions of dailyPartySuggestions) suggestions.refresh();
  if (workspacePath === '/backup') backup.render();
}

const picker = $('#contact-picker');
const pickerSearch = $('#picker-search');
const contactForm = $('#contact-form');
let contactPickerInput;
let editingContact = null;
let deletingContact = null;

function renderContactPicker() {
  renderContactResults($('#picker-list'), pickerSearch.value, contact => {
    const option = node('button', contact.name, 'contact-option');
    option.type = 'button';
    option.dir = 'auto';
    option.addEventListener('click', () => {
      const input = contactPickerInput;
      if (!input) return;
      input.value = contact.name;
      if (input.form === dailySearchForm) input.dataset.selectedContact = contact.name;
      picker.close();
      input.dispatchEvent(new Event('input', { bubbles: true }));
      for (const suggestions of [...partySuggestions, ...dailyPartySuggestions]) suggestions.close();
    });
    return option;
  }, false, contactPickerInput?.form === dailySearchForm);
}

async function openContactPicker(input) {
  contactPickerInput = input;
  $('#contact-picker-title').textContent = {
    sender: 'انتخاب طرف اول',
    recipient: 'انتخاب طرف دوم',
    description: 'انتخاب اسم حساب',
  }[input.name];
  pickerSearch.value = '';
  $('#picker-list').replaceChildren(node('p', 'در حال بارگذاری مخاطبین…', 'contact-empty'));
  picker.showModal();
  try {
    await loadContacts();
    if (picker.open) renderContactPicker();
  } catch (issue) {
    if (picker.open) $('#picker-list').replaceChildren(node('p', issue.message, 'form-error'));
  }
}

function setupContactKeyboard(form) {
  const name = form.elements.name;
  const code = form.elements.accountingCode;
  const submit = form.querySelector('button[type="submit"]');
  const fields = [name, code, submit];
  if (desktopKeyboard) code.placeholder = 'با زدن Tab وارد این فیلد شوید';
  form.addEventListener('keydown', event => {
    if (!desktopKeyboard || form.hidden || event.defaultPrevented || event.isComposing
        || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const index = fields.indexOf(event.target);
    if (index < 0) return;
    if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) {
      event.preventDefault();
      const forward = event.key === 'ArrowLeft' || event.key === 'ArrowDown';
      const next = fields[index + (forward ? 1 : -1)];
      if (next && !next.disabled) next.focus({ preventScroll: true });
    } else if (event.key === 'Enter') {
      event.preventDefault();
      if (!event.repeat && !submit.disabled) form.requestSubmit(submit);
    }
    // Tab and Shift+Tab keep the native form order.
  });
}
setupContactKeyboard(contactForm);

function openContactForm(contact = null) {
  editingContact = contact?.id ?? null;
  contactForm.elements.name.value = contact?.name || '';
  contactForm.elements.accountingCode.value = contact?.accountingCode || '';
  $('#contact-title').textContent = contact ? 'ویرایش مخاطب' : 'افزودن مخاطب';
  $('#contact-dialog').showModal();
  if (desktopKeyboard) contactForm.elements.name.focus({ preventScroll: true });
}

function setupContactDirectoryKeyboard(section) {
  section.addEventListener('keydown', event => {
    if (!desktopKeyboard || section.hidden || workspacePath !== '/contacts' || navigation
        || document.querySelector('dialog[open]') || event.defaultPrevented || event.isComposing
        || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const target = event.target;
    const row = target.closest?.('.contact-row');
    if (event.key === 'Enter' && row && target === row) {
      event.preventDefault();
      if (!event.repeat) row.querySelector('[data-contact-action="edit"]')?.click();
      return;
    }
    if (!['ArrowUp', 'ArrowDown'].includes(event.key)) return;
    // From search, the section itself, or an existing row; normal buttons/links
    // outside the list retain their usual keyboard behavior.
    if (!row && target !== section && target !== $('#contact-search')) return;
    const rows = [...section.querySelectorAll('.contact-row')];
    if (!rows.length) return;
    const current = rows.indexOf(row);
    const direction = event.key === 'ArrowDown' ? 1 : -1;
    const next = current < 0 ? (direction > 0 ? rows[0] : rows.at(-1))
      : rows[Math.max(0, Math.min(rows.length - 1, current + direction))];
    event.preventDefault();
    next.focus({ preventScroll: true });
    next.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  });
}
setupContactDirectoryKeyboard($('#contacts'));

const transferList = $('#transfers');
const transferForm = $('#transfer-form');
const transferDialog = $('#transfer-dialog');
const partySuggestions = [...transferForm.querySelectorAll('[aria-autocomplete="list"]')]
  .map(input => setupPartySuggestions(input));
const backupPartySuggestions = [...$('#backup-filters').querySelectorAll('[aria-autocomplete="list"]')]
  .map(input => setupPartySuggestions(input, true));
const dailyPartySuggestions = dailySearchFields.map(input => setupPartySuggestions(input, false, true));
const receiptEditForm = $('#receipt-edit-form');
setupAmountFormatting(transferForm.elements.amount, desktopKeyboard && !useAmountKeypad);
setupAmountKeypad(transferForm.elements.amount);
setupAmountFormatting(receiptEditForm.elements.amount);
setupAmountKeypad(receiptEditForm.elements.amount);
const actions = $('#transfer-actions');
const messageSelector = '[data-transfer], [data-receipt]';

function openTransferForm(transfer = null) {
  editing = transfer?.id ?? null;
  transferForm.reset();
  renderTransferValidation({});
  $('#transfer-title').textContent = transfer ? 'ویرایش حواله' : 'ثبت حواله بانکی';
  transferForm.querySelector('[type="submit"]').textContent = transfer ? 'ذخیرهٔ تغییرات' : 'ثبت حواله';
  if (transfer) {
    transferForm.elements.amount.value = money(transfer.amount, true);
    for (const field of ['sender', 'description', 'recipient']) transferForm.elements[field].value = transfer[field];
  }
  transferDialog.showModal();
  if (desktopKeyboard) {
    for (const name of ['sender', 'recipient']) {
      transferForm.elements[name].title = 'با کلیدهای بالا و پایین بین پیشنهادها حرکت کنید و با Enter انتخاب کنید.';
    }
  }
  transferForm.elements.amount.focus();
  loadContacts().catch(() => {
    // The full picker can retry without interrupting manual entry.
  });
}

const transferEntryFields = ['amount', 'sender', 'description', 'recipient'];
const validationBox = $('#transfer-validation');
function renderTransferValidation(errors) {
  const list = $('#transfer-validation-list');
  list.replaceChildren(...transferEntryFields.filter(field => errors[field]).map(field => node('li', errors[field])));
  validationBox.hidden = !Object.keys(errors).length;
  for (const field of transferEntryFields) {
    const input = transferForm.elements[field];
    if (errors[field]) {
      input.setAttribute('aria-invalid', 'true');
      const descriptions = new Set((input.getAttribute('aria-describedby') ?? '').split(/\s+/).filter(Boolean));
      descriptions.add('transfer-validation');
      input.setAttribute('aria-describedby', [...descriptions].join(' '));
    } else {
      input.removeAttribute('aria-invalid');
      const remaining = (input.getAttribute('aria-describedby') ?? '').split(/\s+/).filter(id => id && id !== 'transfer-validation');
      if (remaining.length) input.setAttribute('aria-describedby', remaining.join(' '));
      else input.removeAttribute('aria-describedby');
    }
  }
}
transferForm.addEventListener('submit', event => {
  const errors = transferValidation(Object.fromEntries(new FormData(transferForm)));
  renderTransferValidation(errors);
  if (Object.keys(errors).length) {
    event.preventDefault();
    event.stopImmediatePropagation();
    const firstInvalid = transferEntryFields.find(field => errors[field]);
    const input = transferForm.elements[firstInvalid];
    input.focus();
    input.select();
  }
}, { capture: true });
transferForm.addEventListener('input', () => {
  if (!validationBox.hidden) renderTransferValidation(transferValidation(Object.fromEntries(new FormData(transferForm))));
});
transferDialog.addEventListener('close', () => renderTransferValidation({}));
transferForm.addEventListener('keydown', event => {
  if (desktopKeyboard && !event.defaultPrevented && !event.isComposing
      && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey
      && ['ArrowUp', 'ArrowDown'].includes(event.key)) {
    const index = transferEntryFields.indexOf(event.target.name);
    if (index < 0) return;
    event.preventDefault();
    const next = index + (event.key === 'ArrowDown' ? 1 : -1);
    if (transferEntryFields[next]) transferForm.elements[transferEntryFields[next]].focus();
    return;
  }
  if (event.key !== 'Enter' || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  const index = transferEntryFields.indexOf(event.target.name);
  if (index < 0) return;
  event.preventDefault();
  if (event.repeat || transferForm.querySelector('[type="submit"]').disabled) return;
  // A highlighted contact is selected by its own key listener first.
  // Validate required fields only when the last Enter submits the form.
  if (index < transferEntryFields.length - 1) transferForm.elements[transferEntryFields[index + 1]].focus();
  else transferForm.requestSubmit();
});

let bareControl = null;
function canOpenContactWithControl() {
  return desktopKeyboard && workspaceUser && workspacePath === '/contacts' && !navigation
    && !workspace.hidden && !$('#contacts').hidden && !document.querySelector('dialog[open]');
}
function canOpenWithControl() {
  return workspaceUser && workspacePath === '/' && selected === null && !navigation
    && !$('#ledger').hidden && !document.querySelector('dialog[open]') && actions.hidden;
}

function canFocusReceiptWithControl() {
  return desktopKeyboard && workspaceUser && workspacePath === '/' && selected !== null && !navigation
    && !workspace.hidden && !$('#detail').hidden && !document.querySelector('dialog[open]');
}

function focusReceiptAmount({ leaveSelection = false } = {}) {
  const form = $('#conversation .receipt-form');
  const input = form?.elements.amount;
  if (!input || input.disabled || input.readOnly || form.dataset.transferId !== String(selected)) return false;
  if (form.hidden && leaveSelection && receiptSelectionTransfer === selected) changeReceiptSelectionMode(false);
  if (form.hidden) return false;
  if (document.activeElement !== input) input.focus({ preventScroll: true });
  return document.activeElement === input;
}

document.addEventListener('keydown', event => {
  if (event.key !== 'Control') {
    bareControl = null;
    return;
  }
  if (event.repeat) return;
  bareControl = !event.altKey && !event.metaKey && !event.shiftKey
    && (canOpenWithControl() || canFocusReceiptWithControl() || canOpenContactWithControl())
      ? { transferId: selected, path: workspacePath } : null;
}, { capture: true });
document.addEventListener('keyup', event => {
  if (event.key !== 'Control') return;
  const pending = bareControl;
  bareControl = null;
  if (!pending || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey || pending.transferId !== selected || pending.path !== workspacePath) return;
  if (canOpenContactWithControl()) openContactForm();
  else if (canOpenWithControl()) openTransferForm();
  else if (canFocusReceiptWithControl()) {
    if (!actions.hidden) closeTransferActions();
    focusReceiptAmount({ leaveSelection: true });
  }
});
document.addEventListener('pointerdown', () => { bareControl = null; }, { capture: true });
window.addEventListener('blur', () => { bareControl = null; });

function setupPartySuggestions(input, byCode = false, rememberSelection = byCode) {
  const list = $('#' + input.getAttribute('aria-controls'));
  let matches = [];
  let active = -1;
  let dismissed = false;
  const transferKeyboard = desktopKeyboard && input.form === transferForm;

  function close() {
    dismissed = true;
    list.hidden = true;
    input.setAttribute('aria-expanded', 'false');
    input.removeAttribute('aria-activedescendant');
    active = -1;
  }

  function choose(contact) {
    input.value = contact.name;
    if (rememberSelection) input.dataset.selectedContact = contact.name;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    close();
  }

  function refresh() {
    if (document.activeElement !== input || (transferKeyboard && dismissed)) return;
    if (!contactKey(input.value) || (input.form === dailySearchForm && input.dataset.selectedContact === input.value)) {
      close();
      return;
    }
    const activeId = transferKeyboard && !list.hidden ? matches[active]?.id : undefined;
    matches = contactMatches(input.value, byCode, byCode || input.form === dailySearchForm);
    list.replaceChildren(...matches.map(contact => {
      const option = node('button', contact.name, 'party-option');
      option.type = 'button';
      option.tabIndex = -1;
      option.id = list.id + '-' + contact.id;
      option.dir = 'auto';
      option.setAttribute('role', 'option');
      option.setAttribute('aria-selected', 'false');
      option.addEventListener('mousedown', event => event.preventDefault());
      option.addEventListener('click', () => choose(contact));
      return option;
    }));
    active = -1;
    input.removeAttribute('aria-activedescendant');
    list.hidden = !matches.length;
    input.setAttribute('aria-expanded', String(matches.length > 0));
    if (activeId !== undefined) {
      const index = matches.findIndex(contact => contact.id === activeId);
      if (index !== -1) setActive(index);
    }
  }

  input.addEventListener('input', () => {
    dismissed = false;
    if (input.dataset.selectedContact !== input.value) delete input.dataset.selectedContact;
    refresh();
  });
  input.addEventListener('focus', () => {
    dismissed = false;
    refresh();
  });
  input.addEventListener('blur', event => {
    if (event.relatedTarget && !list.contains(event.relatedTarget)) close();
  });
  document.addEventListener('pointerdown', event => {
    if (event.target !== input && !list.contains(event.target)) close();
  }, { capture: true });
  function setActive(index) {
    list.children[active]?.setAttribute('aria-selected', 'false');
    active = index;
    const option = list.children[active];
    input.setAttribute('aria-activedescendant', option.id);
    option.setAttribute('aria-selected', 'true');
    // Scroll only the suggestions list, not the document or open keyboard.
    const optionRect = option.getBoundingClientRect();
    const listRect = list.getBoundingClientRect();
    if (optionRect.top < listRect.top) list.scrollTop -= listRect.top - optionRect.top;
    else if (optionRect.bottom > listRect.bottom) list.scrollTop += optionRect.bottom - listRect.bottom;
  }

  input.addEventListener('keydown', event => {
    if (transferKeyboard && (event.isComposing || event.ctrlKey || event.metaKey || event.shiftKey)) return;
    // When closed, plain arrows belong to the form; Alt+Down explicitly reopens suggestions.
    if (event.key === 'ArrowDown' && list.hidden && (!transferKeyboard || event.altKey)) {
      dismissed = false;
      refresh();
    }
    if (list.hidden) return;
    if (event.key === 'Tab') {
      close();
      if (transferKeyboard && !event.altKey) {
        event.preventDefault();
        const index = transferEntryFields.indexOf(input.name);
        const next = transferForm.elements[transferEntryFields[index + 1]]
          || transferForm.querySelector('[type="submit"]');
        next.focus();
      }
    } else if (event.key === 'Escape') {
      event.preventDefault();
      close();
    } else if (transferKeyboard && event.key === 'Enter' && !event.altKey && (active === -1 || event.repeat)) {
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) setActive(0);
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const direction = event.key === 'ArrowDown' ? 1 : -1;
      setActive(active === -1 && direction === -1 ? matches.length - 1
        : (active + direction + matches.length) % matches.length);
    } else if (event.key === 'Enter' && active !== -1) {
      event.preventDefault();
      choose(matches[active]);
    }
  });
  return { refresh, close };
}

function closeTransferActions(restoreFocus = false) {
  actions.hidden = true;
  if (restoreFocus) menuRow?.focus({ preventScroll: true });
  menuRow = null;
}

function messageAction(row) {
  if (!row) return null;
  if (row.dataset.receipt) {
    const receipt = transfers.find(transfer => transfer.id === selected)?.receipts
      .find(item => item.id === Number(row.dataset.receipt));
    return receipt?.canEdit ? { item: receipt, label: 'فیش', resource: 'receipts' } : null;
  }
  const transfer = transfers.find(item => item.id === Number(row.dataset.transfer));
  return transfer?.canEdit ? { item: transfer, label: 'حواله', resource: 'transfers' } : null;
}

function openTransferActions(row, x, y) {
  const action = messageAction(row);
  if (!action || (action.resource === 'receipts' && receiptSelectionTransfer === selected)) return false;
  menuRow = row;
  $('#add-followup').hidden = action.resource !== 'transfers';
  $('#edit-transfer').textContent = 'ویرایش ' + action.label;
  $('#delete-transfer').textContent = 'حذف ' + action.label;
  actions.hidden = false;
  actions.style.left = Math.max(4, Math.min(x, document.documentElement.clientWidth - actions.offsetWidth - 4)) + 'px';
  actions.style.top = Math.max(4, Math.min(y, document.documentElement.clientHeight - actions.offsetHeight - 4)) + 'px';
  $('#edit-transfer').focus({ preventScroll: true });
  return true;
}

function clearPress() {
  clearTimeout(press?.timer);
  press = null;
}

$('#workspace').addEventListener('selectstart', event => {
  if (event.target.closest(messageSelector)) event.preventDefault();
});
$('#workspace').addEventListener('contextmenu', event => {
  const row = event.target.closest(messageSelector);
  if (!row) return;
  if (!openTransferActions(row, event.clientX, event.clientY)) return;
  event.preventDefault();
  if (press) {
    clearTimeout(press.timer);
    press.long = true;
  }
});
$('#workspace').addEventListener('keydown', event => {
  const row = event.target.closest(messageSelector);
  if (!row || !(event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10'))) return;
  const bounds = row.getBoundingClientRect();
  if (openTransferActions(row, bounds.left, bounds.bottom)) event.preventDefault();
});
$('#workspace').addEventListener('pointerdown', event => {
  const row = event.target.closest(messageSelector);
  if (!row || event.target.closest('.reaction, .receipt-selectable') || event.pointerType === 'mouse' || !event.isPrimary) return;
  suppressClickUntil = 0;
  clearPress();
  const { pointerId, clientX, clientY } = event;
  press = { pointerId, clientX, clientY, timer: setTimeout(() => {
    press.long = openTransferActions(row, clientX, clientY);
  }, 520) };
});
document.addEventListener('pointermove', event => {
  if (press?.pointerId === event.pointerId && !press.long &&
      Math.hypot(event.clientX - press.clientX, event.clientY - press.clientY) > 10) clearPress();
});
for (const type of ['pointerup', 'pointercancel']) {
  document.addEventListener(type, event => {
    if (press?.pointerId !== event.pointerId) return;
    if (press.long) suppressClickUntil = performance.now() + 500;
    clearPress();
  });
}
document.addEventListener('pointerdown', event => {
  if (!actions.hidden && !actions.contains(event.target)) closeTransferActions();
});
document.addEventListener('keydown', event => {
  if (event.defaultPrevented || event.isComposing || event.key !== 'Escape') return;
  if (desktopKeyboard && event.repeat) { event.preventDefault(); return; }
  // Native dialog cancellation closes the topmost dialog only.
  if (document.querySelector('dialog[open]')) return;
  if (!actions.hidden) {
    event.preventDefault();
    closeTransferActions(true);
  } else if (receiptSelectionTransfer !== null && !event.target.matches?.('input, textarea, select')) {
    event.preventDefault();
    changeReceiptSelectionMode(false);
    $('#receipt-select-mode').focus();
  } else if (desktopKeyboard && workspaceUser && !navigation && !workspace.hidden) {
    if ($('#ledger-filter').open) {
      event.preventDefault();
      $('#ledger-filter').open = false;
      $('#ledger-filter summary').focus();
      return;
    }
    const visible = screens.find(screen => !screen.hidden);
    const back = visible?.querySelector('.back-control')
      ?? (workspacePath !== '/' && workspaceUser.role !== 'superadmin' ? workspace.querySelector('.nav-links a[href="/"]') : null);
    if (back) { event.preventDefault(); back.click(); }
  }
});
window.addEventListener('resize', () => closeTransferActions(true));
function openMessageEdit(row) {
  const action = messageAction(row);
  if (!action || document.querySelector('dialog[open]')) return;
  row.focus({ preventScroll: true });
  if (action.resource === 'transfers') {
    openTransferForm(action.item);
  } else {
    editingReceipt = action.item.id;
    receiptEditForm.elements.amount.value = money(action.item.amount, true);
    receiptEditForm.elements.trackingCode.value = action.item.tracking_code;
    $('#receipt-dialog').showModal();
    if (desktopKeyboard) receiptEditForm.elements.amount.focus({ preventScroll: true });
  }
}

function openMessageDelete(row) {
  const action = messageAction(row);
  if (!action || document.querySelector('dialog[open]') || $('#confirm-delete').disabled) return;
  deleting = action;
  const title = 'حذف ' + action.label;
  $('#delete-title').textContent = title;
  $('#confirm-delete').textContent = title;
  const amount = money(action.item.amount, true) + ' میلیون تومان';
  $('#delete-description').textContent = action.resource === 'receipts'
    ? 'فیش ' + amount + (action.item.tracking_code ? ' (' + action.item.tracking_code + ')' : '')
      + ' از حواله پنهان می‌شود و جمع فیش‌ها دوباره محاسبه می‌شود.'
    : 'حوالهٔ ' + amount + ' از ' + action.item.sender + ' به ' + action.item.recipient
      + ' و فیش‌های آن از دفتر حواله‌ها پنهان می‌شوند.';
  row.focus({ preventScroll: true });
  $('#delete-dialog').showModal();
  $('#cancel-delete').focus({ preventScroll: true });
}

$('#edit-transfer').addEventListener('click', () => {
  const row = menuRow;
  closeTransferActions();
  openMessageEdit(row);
});
$('#delete-transfer').addEventListener('click', () => {
  const row = menuRow;
  closeTransferActions();
  openMessageDelete(row);
});
const followupDialog = $('#followup-dialog');
const followupForm = $('#followup-form');
const followupText = $('#followup-text');
const followupSubmit = $('#followup-submit');
const clearFollowupNote = $('#followup-clear-note');
let followupEditor;

function openFollowup(mode, entry) {
  const pending = Boolean(entry.transfer?.followup_pending);
  const [title, label, submit] = {
    add: ['افزودن به نیاز به پیگیری', 'دلیل پیگیری (اختیاری)', 'افزودن به پیگیری'],
    note: ['توضیح پیگیری', 'توضیح پیگیری (اختیاری)', 'ذخیرهٔ توضیح'],
    result: ['نتیجهٔ پیگیری', 'نتیجهٔ پیگیری (اختیاری)', pending ? 'انجام شد' : 'ذخیرهٔ نتیجه'],
    remove: ['برداشتن از پیگیری', '', 'برداشتن از پیگیری'],
  }[mode];
  followupEditor = { mode, entry };
  const removing = mode === 'remove';
  $('#followup-dialog-title').textContent = title;
  $('#followup-text-label').textContent = label;
  $('#followup-text-field').hidden = removing;
  $('#followup-remove-message').hidden = !removing;
  followupText.required = false;
  followupText.value = (mode === 'note' ? entry.note : mode === 'result' && !pending ? entry.result : '') ?? '';
  clearFollowupNote.hidden = mode !== 'note' || !entry.note;
  followupSubmit.textContent = submit;
  followupSubmit.className = removing ? 'danger' : 'primary';
  followupDialog.showModal();
  (removing ? followupDialog.querySelector('.close') : followupText).focus();
}

clearFollowupNote.addEventListener('click', () => {
  followupText.value = '';
  followupForm.requestSubmit(followupSubmit);
});
bindForm(followupForm, async ({ text }) => {
  const { mode, entry } = followupEditor;
  if (mode === 'add') {
    return { ...await api('follow-ups', { transferId: entry.id, note: text }), addedFromTransfer: true };
  }
  const path = 'follow-ups/' + entry.id;
  if (mode === 'remove') return api(path, {}, 'DELETE');
  return api(path, { [mode]: text }, 'PATCH');
}, async result => {
  if (result.addedFromTransfer) {
    if (workspacePath === '/') await navigateWorkspace(new URL('/follow-ups', location.href), 'push');
    if (result.existing) notify('این حواله از قبل در فهرست پیگیری است.');
  } else if (workspacePath === '/follow-ups') {
    await refreshFollowup(result.id);
  }
});
$('#add-followup').addEventListener('click', () => {
  const row = menuRow;
  const action = messageAction(row);
  closeTransferActions();
  if (action?.resource !== 'transfers') return;
  row.focus();
  openFollowup('add', action.item);
});

function handleDetailMessageKeyboard(event) {
  if (!desktopKeyboard || event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey
      || event.metaKey || event.shiftKey || !canFocusReceiptWithControl() || !actions.hidden
      || receiptSelectionTransfer === selected) return;
  const target = event.target;
  const row = target.closest?.('#conversation .receipt-thread > [data-receipt]');
  const original = target.closest?.('#conversation .original-message[data-transfer]');
  // Never delete a focused input or a registration/status control.
  if (event.key === 'Delete' || event.key === 'Enter') {
    const active = target === row ? row : target === original && event.key === 'Delete' ? original : null;
    if (!active || !messageAction(active)) return;
    event.preventDefault();
    if (!event.repeat) {
      if (event.key === 'Delete') openMessageDelete(active);
      else openMessageEdit(active);
    }
    return;
  }
  if (!['ArrowUp', 'ArrowDown'].includes(event.key)) return;
  const form = target.closest?.('#conversation .receipt-form');
  const emptyAmount = form && target === form.elements.amount && !form.elements.amount.value.trim()
    && !form.elements.trackingCode.value.trim() && !form.querySelector('button[type="submit"]').disabled;
  if (!emptyAmount && target.closest?.('input, textarea, select, [contenteditable], button, a, summary')) return;
  if (!row && !original && !emptyAmount && target !== document.body && target !== $('#detail')
      && target !== $('#conversation')) return;
  const rows = [...$('#conversation').querySelectorAll('.receipt-thread > [data-receipt][tabindex="0"]')];
  if (!rows.length) return;
  event.preventDefault();
  const direction = event.key === 'ArrowDown' ? 1 : -1;
  const current = rows.indexOf(row);
  const next = current < 0 ? (direction < 0 ? rows.at(-1) : rows[0])
    : rows[Math.max(0, Math.min(rows.length - 1, current + direction))];
  next.focus({ preventScroll: true });
  next.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}
document.addEventListener('keydown', handleDetailMessageKeyboard);

document.addEventListener('keydown', event => {
  if (!desktopKeyboard || event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey
      || event.metaKey || event.shiftKey || !canOpenWithControl() || $('#ledger-filter').open) return;
  const target = event.target;
  const row = target.closest?.('#transfers [data-transfer]');
  if (target.closest?.('input, textarea, select, [contenteditable], button, a, summary') && !target.matches('.thread-link')) return;
  if (row && (target === row || target.matches('.thread-link'))) {
    if (event.key === 'Delete' && messageAction(row)) {
      event.preventDefault();
      if (!event.repeat) openMessageDelete(row);
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      if (!event.repeat) row.querySelector('.thread-link').click();
      return;
    }
  }
  if (!['ArrowUp', 'ArrowDown'].includes(event.key)) return;
  const rows = [...transferList.querySelectorAll('[data-transfer]')];
  if (!rows.length) return;
  event.preventDefault();
  const direction = event.key === 'ArrowDown' ? 1 : -1;
  const current = rows.indexOf(row);
  const visible = rows.filter(item => {
    const rect = item.getBoundingClientRect();
    return rect.bottom > 0 && rect.top < window.innerHeight;
  });
  const next = current < 0
    ? (direction < 0 ? visible.at(-1) ?? rows.at(-1) : visible[0] ?? rows[0])
    : rows[Math.max(0, Math.min(rows.length - 1, current + direction))];
  next.focus({ preventScroll: true });
  next.scrollIntoView({ block: 'nearest', inline: 'nearest' });
});

transferList.addEventListener('click', event => {
  const row = event.target.closest('[data-transfer]');
  if (!row) return;
  if (performance.now() < suppressClickUntil) return;
  const transferId = Number(row.dataset.transfer);
  const url = new URL(location.href);
  url.searchParams.set('transfer', transferId);
  const link = row.querySelector('.thread-link');
  const resultPosition = { transferId, offset: link.getBoundingClientRect().top, scrollY: window.scrollY };
  navigation?.abort();
  pushWorkspaceEntry(url, resultPosition);
  showWorkspacePage(url, 'push');
});
const ledgerFilterMenu = $('#ledger-filter');
$('.ledger-filter-panel').addEventListener('change', event => {
  const filter = event.target.dataset.ledgerFilter;
  if (!filter) return;
  if (event.target.checked) ledgerFilters.add(filter);
  else ledgerFilters.delete(filter);
  renderList();
  window.scrollTo(0, 0);
});
$('#ledger-filter-clear').addEventListener('click', () => {
  ledgerFilters.clear();
  renderList();
  ledgerFilterMenu.querySelector('[data-ledger-filter]').focus({ preventScroll: true });
  window.scrollTo(0, 0);
});
document.addEventListener('pointerdown', event => {
  if (ledgerFilterMenu.open && !ledgerFilterMenu.contains(event.target)) ledgerFilterMenu.open = false;
});
ledgerFilterMenu.addEventListener('keydown', event => {
  if (event.key !== 'Escape' || !ledgerFilterMenu.open) return;
  event.preventDefault();
  ledgerFilterMenu.open = false;
  ledgerFilterMenu.querySelector('summary').focus();
});
$('#back-to-ledger').addEventListener('click', () => {
  if (resultBackLabels.has(resultBackPath())) {
    history.back();
    return;
  }
  const previous = selected;
  selected = null;
  renderList(previous);
  renderDetail();
  $('#detail').classList.remove('screen-enter');
  $('#ledger').classList.add('screen-enter');
  if (new URLSearchParams(location.search).has('transfer')) history.replaceState(null, '', '/');
  const row = $(`[data-transfer="${previous}"]`);
  (row ?? $('#ledger-filter summary')).focus();
  sectionGuide?.schedule();
});
if (desktopKeyboard) {
  $('#new-transfer-shortcut').hidden = false;
  $('#new-contact-shortcut').hidden = false;
  $('#new-transfer').title = 'ثبت حواله — کلید Ctrl';
  $('#new-contact').title = 'افزودن مخاطب — کلید Ctrl';
}
$('#new-transfer').addEventListener('click', () => openTransferForm());
const userDialog = $('#user-dialog');
const userForm = $('#user-form');
const userPassword = $('#new-user-password');
const passwordToggle = $('#show-user-password');
let userDialogMode = 'create';
let chosenUser = null;
let accountantToDelete = null;

function openUserDialog(mode, user = null) {
  userDialogMode = mode;
  chosenUser = user;
  userForm.reset();
  const resetPassword = mode === 'password';
  const edit = mode === 'edit';
  $('#user-title').textContent = resetPassword ? 'تغییر رمز حسابدار' : (edit ? 'ویرایش حسابدار' : 'افزودن حسابدار');
  const context = $('#user-dialog-context');
  context.hidden = !resetPassword;
  context.textContent = resetPassword ? `حساب «${user.name}» پس از تغییر رمز باید دوباره وارد شود.` : '';
  $('#user-name-field').hidden = resetPassword;
  $('#user-username-field').hidden = resetPassword;
  $('#user-password-field').hidden = edit;
  userForm.elements.name.disabled = resetPassword;
  userForm.elements.username.disabled = resetPassword;
  userPassword.disabled = edit;
  userForm.elements.name.value = edit ? user.name : '';
  userForm.elements.username.value = edit ? user.username : '';
  userForm.querySelector('[type="submit"]').textContent = resetPassword ? 'ذخیرهٔ رمز جدید'
    : (edit ? 'ذخیرهٔ تغییرات' : 'ساخت حساب');
  userDialog.showModal();
  (resetPassword ? userPassword : userForm.elements.name).focus();
}

function confirmAccountantDelete(user) {
  accountantToDelete = user;
  $('#user-delete-message').textContent = `حساب «${user.name}» از فهرست حذف می‌شود و دسترسی‌اش قطع خواهد شد. حواله‌ها و فیش‌های قبلی او در دفتر می‌مانند.`;
  $('#user-delete-dialog').showModal();
}

$('#new-user').addEventListener('click', () => openUserDialog('create'));
$('#user-search').addEventListener('input', renderUsers);
passwordToggle.addEventListener('click', () => {
  const visible = userPassword.type === 'password';
  userPassword.type = visible ? 'text' : 'password';
  passwordToggle.textContent = visible ? 'پنهان‌کردن' : 'نمایش رمز';
});
userDialog.addEventListener('close', () => {
  userForm.reset();
  userPassword.type = 'password';
  passwordToggle.textContent = 'نمایش رمز';
});
for (const input of dailySearchFields) {
  input.addEventListener('input', () => {
    const now = new Date();
    if ((dailySelectedDay || dayKey.format(now)) !== shownDay) renderDaily(now);
    else renderDailyResults();
  });
}
dailySearchForm.addEventListener('submit', event => event.preventDefault());
$('#daily-checklist-refresh').addEventListener('click', () => refreshDailyChecklist());
$('#daily-back-today').addEventListener('click', () => {
  dailySelectedDay = '';
  renderDaily();
  loadDaily().catch(issue => { if (issue.name !== 'AbortError') notify(issue.message); });
});
// Apply one latest snapshot per changed transfer. Identical own-write echoes
// are ignored; deleted transfers cannot survive a delta or a reconnect.
function mergeLiveTransfers(current, updates) {
  const byId = new Map(current.map(transfer => [transfer.id, transfer]));
  let changed = false;
  for (const [id, transfer] of updates) {
    if (!transfer) { changed = byId.delete(id) || changed; continue; }
    if (JSON.stringify(byId.get(id)) === JSON.stringify(transfer)) continue;
    byId.set(id, transfer);
    changed = true;
  }
  return changed ? [...byId.values()].sort((a, b) => b.id - a.id) : current;
}

function stopLiveSync() {
  liveSource?.close();
  liveSource = null;
  liveConnected = false;
  liveRefresh?.abort();
  clearTimeout(liveTimer);
  liveTimer = undefined;
  liveReset = false;
  liveChecklist = null;
  liveDraftWarning = null;
  liveTransfers.clear();
  liveKinds.clear();
}

function queueLiveReset() {
  if (!workspaceUser || workspaceUser.role === 'superadmin') return;
  liveReset = true;
  scheduleLiveUpdates();
}

function startLiveSync() {
  if (!workspaceUser || workspaceUser.role === 'superadmin' || document.hidden || liveSource || !window.EventSource) return;
  const source = new EventSource('/api/events');
  liveSource = source;
  source.addEventListener('ready', () => {
    if (liveSource !== source) return;
    liveConnected = true;
    queueLiveReset(); // Initial handshake and reconnect recover missed changes.
  });
  source.addEventListener('error', () => {
    if (liveSource !== source) return;
    liveConnected = false;
    if (source.readyState === EventSource.CLOSED) {
      source.close();
      liveSource = null;
      // EventSource does not reconnect on some non-200 responses.
      setTimeout(startLiveSync, 10000);
    }
  });
  source.addEventListener('revoked', () => {
    if (liveSource === source) showLogin();
  });
  source.addEventListener('message', event => {
    if (liveSource !== source || !workspaceUser) return;
    let message;
    try { message = JSON.parse(event.data); } catch { queueLiveReset(); return; }
    if (navigation || liveReset || message.kind === 'reset') { queueLiveReset(); return; }
    if (message.kind === 'transfer' && Number.isSafeInteger(message.id)) {
      liveTransfers.set(message.id, message.transfer);
      // A newer transfer can invalidate a previously received checklist tick.
      liveChecklist = null;
      if (liveTransfers.size > 200) { liveTransfers.clear(); queueLiveReset(); return; }
    } else if (message.kind === 'checklist' && message.day === checklistShownDay && message.entry?.key) {
      if (liveChecklist?.day !== message.day) liveChecklist = { day: message.day, changes: new Map() };
      liveChecklist.changes.set(message.entry.key, message.entry);
    } else if (['users', 'contacts'].includes(message.kind)) liveKinds.add(message.kind);
    scheduleLiveUpdates();
  });
}

function scheduleLiveUpdates() {
  if (liveTimer !== undefined || liveRefresh || !workspaceUser || document.hidden
      || !(liveReset || liveTransfers.size || liveKinds.size || liveChecklist)) return;
  liveTimer = setTimeout(() => {
    liveTimer = undefined;
    flushLiveUpdates().catch(issue => { console.warn('Live update deferred:', issue); liveRefresh = null; queueLiveReset(); });
  }, 250);
}

for (const type of ['pointerdown', 'wheel', 'touchmove', 'keydown', 'input']) {
  document.addEventListener(type, () => { liveInteractionVersion++; }, { passive: true, capture: true });
}

function liveEditingBlocked() {
  if (document.querySelector('dialog[open]') || menuRow || press) return true;
  if ((liveReset || liveKinds.has('contacts')) && document.activeElement?.getAttribute('aria-expanded') === 'true'
      && document.activeElement?.getAttribute('role') === 'combobox') return true;
  if (workspacePath !== '/' || selected === null) return false;
  // Do not move the receipt layout while the native mobile keyboard is active.
  if (mobileReceiptView.matches && (nativeReceiptFieldFocused() || receiptDetail.classList.contains('receipt-text-editing'))) return true;
  const draft = $('#conversation .receipt-form');
  // Keep a draft intact if a reset or another user removes its transfer.
  const hasDraft = [...(draft?.querySelectorAll('input, textarea') ?? [])]
    .some(field => field.type !== 'hidden' && field.value.trim());
  if (hasDraft && liveTransfers.has(selected) && !liveTransfers.get(selected)) {
    if (liveDraftWarning !== selected) {
      liveDraftWarning = selected;
      notify('این حواله حذف شده است؛ متن در حال ورود را قبل از ترک صفحه کپی کنید.');
    }
    return true;
  }
  return Boolean(draft?.querySelector('button[type="submit"]:disabled'));
}

function liveScrollAnchor() {
  if (workspacePath === '/list') return { y: window.scrollY };
  const selectors = '[data-receipt], [data-transfer], [data-result-transfer], [data-checklist-key], .report-day[data-day]';
  const visible = [...workspace.querySelectorAll(selectors)].find(row => {
    const rect = row.getBoundingClientRect();
    return rect.bottom > 72 && rect.top < window.innerHeight && rect.width > 0;
  });
  const attributes = visible && ['data-receipt', 'data-transfer', 'data-result-transfer', 'data-result-receipt', 'data-checklist-key', 'data-checklist-action', 'data-day']
    .filter(name => visible.hasAttribute(name)).map(name => '[' + name + '="' + CSS.escape(visible.getAttribute(name)) + '"]');
  return { selector: attributes?.join(''), offset: visible?.getBoundingClientRect().top, y: window.scrollY, transferId: Number(visible?.dataset.transfer) || null };
}

function restoreLiveScroll(anchor) {
  const row = anchor.selector && [...workspace.querySelectorAll(anchor.selector)].find(item => item.getBoundingClientRect().width > 0);
  if (row) {
    const delta = row.getBoundingClientRect().top - anchor.offset;
    if (Math.abs(delta) > 1) window.scrollBy(0, delta);
  } else if (Math.abs(window.scrollY - anchor.y) > 1) window.scrollTo(0, anchor.y);
}

async function flushLiveUpdates() {
  if (!workspaceUser || document.hidden || liveRefresh) return;
  if (navigation || liveBusy || dailyChecklistSaving || liveEditingBlocked()) { scheduleLiveUpdates(); return; }
  const path = workspacePath;
  const generation = sessionGeneration;
  const controller = new AbortController();
  liveRefresh = controller;
  const { signal } = controller;
  const updates = new Map(liveTransfers);
  const kinds = new Set(liveKinds);
  const checklist = liveChecklist;
  const reset = liveReset || kinds.has('users');
  liveTransfers.clear(); liveKinds.clear(); liveChecklist = null; liveReset = false;
  const interaction = liveInteractionVersion;
  const anchor = liveScrollAnchor();
  const keyboardFocus = smartKeyboard?.rememberFocus();
  const receiptAnchor = path === '/' && selected !== null ? receiptSelectionAnchor() : null;
  try {
    if (!path) return;
    if (reset) {
      // Only the active view is recovered. Never navigate, reset filters or dialogs.
      if (path === '/') {
        const snapshot = await getPageData('transfers', signal);
        if (liveEditingBlocked() || (selected !== null && !snapshot.some(transfer => transfer.id === selected)
            && [...($('#conversation .receipt-form')?.querySelectorAll('input, textarea') ?? [])].some(field => field.type !== 'hidden' && field.value.trim()))) {
          if (selected !== null && !snapshot.some(transfer => transfer.id === selected)) liveTransfers.set(selected, null);
          else liveReset = true;
          return;
        }
        transfers = snapshot;
        ++detailRefreshSequence;
        renderList(anchor.transferId);
        if (selected !== null) renderDetail();
      } else if (path === '/reports') await loadDaily(signal, true);
      else if (path === '/backup') await backup.load(signal);
      else if (path === '/list') await refreshDailyChecklist(signal);
      else if (path === '/section-5') await loadReports(signal);
      else if (path === '/section-5/day') await loadReportDay(new URL(location.href).searchParams.get('date'), signal);
      else if (path === '/follow-ups') await loadFollowups(signal);
      else if (path === '/changes') await loadRecentChanges(signal);
      else if (path === '/trash') await loadTrash(signal);
      else if (path === '/users' && workspaceUser.role === 'admin') await loadUsers(signal);
      if (['/', '/backup', '/reports', '/contacts'].includes(path)) await loadContacts(signal);
    } else {
      if (updates.size) {
        if (path === '/') {
          const previous = transfers;
          const before = previous.find(transfer => transfer.id === selected);
          transfers = mergeLiveTransfers(previous, updates);
          if (previous !== transfers) {
            ++detailRefreshSequence;
            const after = transfers.find(transfer => transfer.id === selected);
            // Do not touch the hidden ledger while a receipt thread is open.
            if (selected === null || !after) renderList(anchor.transferId);
            if (before !== after && selected !== null) renderDetail();
          }
        } else if (path === '/reports') {
          const merged = mergeLiveTransfers(dailyTransfers, updates);
          if (merged !== dailyTransfers) { dailyTransfers = merged; renderDailyResults(true); }
        } else if (path === '/backup') backup.applyLiveTransfers(updates);
        else if (path === '/section-5' || path === '/section-5/day') {
          const merged = mergeLiveTransfers(reportTransfers, updates);
          if (merged !== reportTransfers) {
            reportTransfers = merged;
            if (path === '/section-5') renderReports(merged);
            else renderReportDay(new URL(location.href).searchParams.get('date'), merged);
          }
        } else if (path === '/follow-ups') await loadFollowups(signal);
        else if (path === '/changes') await loadRecentChanges(signal);
      else if (path === '/trash') await loadTrash(signal);
      }
      if (path === '/list') {
        if (checklist && checklist.day === checklistShownDay && !updates.size) {
          if (dailyChecklistEntries && [...checklist.changes].every(([key, entry]) =>
              dailyChecklistEntries.some(current => current.key === key && current.fingerprint === entry.fingerprint))) {
            ++dailyChecklistSequence;
            const merged = dailyChecklistEntries.map(entry => checklist.changes.get(entry.key) ?? entry);
            merged.sort((a, b) => Number(a.completed) - Number(b.completed) || a.name.localeCompare(b.name, 'fa-IR'));
            renderDailyChecklist(merged);
          } else await refreshDailyChecklist(signal);
        } else if (updates.size) await refreshDailyChecklist(signal);
      }
      if (kinds.has('contacts') && ['/', '/reports', '/backup', '/contacts'].includes(path)) await loadContacts(signal);
      if (kinds.has('users') && path === '/users' && workspaceUser.role === 'admin') await loadUsers(signal);
    }
    signal.throwIfAborted();
    if (generation !== sessionGeneration || path !== workspacePath) return;
    if (path === '/' && selected !== null && !transfers.some(transfer => transfer.id === selected)) {
      selected = null;
      const url = new URL(location.href); url.searchParams.delete('transfer');
      history.replaceState(history.state, '', url);
      notify('این حواله توسط کاربر دیگری حذف شده است.');
    }
    if (interaction === liveInteractionVersion) {
      if (receiptAnchor) restoreReceiptSelectionAnchor(receiptAnchor);
      else restoreLiveScroll(anchor);
      smartKeyboard?.restoreFocus(keyboardFocus);
    }
  } catch (issue) {
    if (issue.name !== 'AbortError' && issue.status !== 401 && generation === sessionGeneration) {
      // Retrying on a timer avoids tight loops during a network failure.
      setTimeout(queueLiveReset, 5000);
    }
  } finally {
    if (liveRefresh === controller) liveRefresh = null;
    scheduleLiveUpdates();
  }
}

document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    liveSource?.close();
    liveSource = null;
    liveConnected = false;
    liveRefresh?.abort();
  } else {
    startLiveSync();
    queueLiveReset();
  }
});
setInterval(() => {
  if (document.hidden || !workspaceUser || workspaceUser.role === 'superadmin') return;
  if (workspacePath === '/list' && (!liveConnected || (!checklistSelectedDay && dayKey.format(new Date()) !== checklistShownDay))) queueLiveReset();
}, 12000);
setInterval(() => {
  if (!document.hidden && !liveConnected && workspaceUser && workspaceUser.role !== 'superadmin' && workspacePath !== '/list') queueLiveReset();
}, 30000);
const backup = createBackup({
  readTransfers: signal => getPageData('transfers', signal),
  contactNameByCode: value => contactByCode(value)?.name,
  transferPreview, receiptMessage, datedEntries,
  node, money, number, dayKey, solarDate, time, weekday, mergeLiveTransfers,
});
const reportCalendar = setupSolarCalendar({
  todayKey: () => dayKey.format(new Date()),
  formatDay: date => solarDate.format(date),
  onChange: field => {
    if (field.closest('#backup')) backup.render();
    else if (field.closest('#checklist')) selectDailyChecklistDay(field.dataset.day);
    else filterReportDays();
  },
});
$('#report-day-back').addEventListener('click', event => {
  if (!history.state?.reportDayFromList || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || event.button !== 0) return;
  event.preventDefault();
  history.back();
});
$('#report-date-clear').addEventListener('click', () => {
  reportCalendar.clear($('#reports'));
  filterReportDays();
  $('#report-date-from').focus();
});
$('#backup-clear').addEventListener('click', () => {
  reportCalendar.clear($('#backup'));
  backup.clear();
  $('#backup-date-from').focus();
});
window.addEventListener('pageshow', event => {
  if (event.persisted) { startLiveSync(); queueLiveReset(); }
});
setInterval(() => {
  if (workspacePath === '/reports' && !dailySelectedDay && dayKey.format(new Date()) !== shownDay) {
    renderDaily();
    loadDaily().catch(error => notify(error.message));
  }
}, 30000);
$('#new-contact').addEventListener('click', () => openContactForm());
$('#contact-search').addEventListener('input', renderContacts);
pickerSearch.addEventListener('input', renderContactPicker);
transferDialog.addEventListener('close', () => {
  for (const suggestions of partySuggestions) suggestions.close();
});
for (const form of [transferForm, dailySearchForm]) {
  for (const button of form.querySelectorAll('[data-pick-contact]')) {
    button.addEventListener('click', () => openContactPicker(form.elements[button.dataset.pickContact]));
  }
}
function setupDeleteConfirmationKeyboard(dialog, cancel, confirm) {
  dialog.addEventListener('keydown', event => {
    if (!desktopKeyboard || !dialog.open || event.defaultPrevented || event.isComposing
        || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const current = event.target;
    if (current !== cancel && current !== confirm) return;
    if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      event.preventDefault();
      const next = event.key === 'ArrowUp' ? cancel : confirm;
      if (!next.disabled) next.focus({ preventScroll: true });
    } else if (event.key === 'Enter') {
      event.preventDefault();
      if (!event.repeat && !current.disabled) current.click();
    }
  });
}
setupDeleteConfirmationKeyboard($('#delete-dialog'), $('#cancel-delete'), $('#confirm-delete'));
$('#cancel-delete').addEventListener('click', () => $('#delete-dialog').close());
for (const button of document.querySelectorAll('dialog .close')) {
  button.addEventListener('click', () => button.closest('dialog').close());
}
async function logout() {
  stopLiveSync();
  try {
    await api('logout', {});
    location.replace('/');
  } catch (error) { notify(error.message); startLiveSync(); }
}
$('#logout').addEventListener('click', logout);
$('#shop-logout').addEventListener('click', logout);
const fullBackupLink = $('#system-backup-download-link');
const backupEndpoint = action => (workspaceUser.role === 'superadmin' ? 'system-backup/' : 'shop-backup/') + action;
bindForm($('#system-backup-export-form'), () => {
  $('#system-backup-download').hidden = true;
  return api(backupEndpoint('export'), {});
}, async ({ path, filename }) => {
  fullBackupLink.href = path;
  fullBackupLink.download = filename;
  $('#system-backup-download').hidden = false;
  fullBackupLink.focus();
  fullBackupLink.click();
});
fullBackupLink.addEventListener('click', event => {
  const telegram = telegramDownloadBridge();
  if (!telegram) return;
  event.preventDefault();
  try {
    if (telegram.download(fullBackupLink.href, fullBackupLink.download)) return;
  } catch {
    // Older Telegram clients can open the download URL in the browser.
  }
  telegram.open(fullBackupLink.href);
});
const fullRestoreForm = $('#system-backup-restore-form');
bindForm(fullRestoreForm, () => api(backupEndpoint('restore'), new FormData(fullRestoreForm)), async result => {
  if (workspaceUser.role === 'admin') {
    const transfers = result.transfers.added + result.transfers.restored;
    const receipts = result.receipts.added + result.receipts.restored;
    const contacts = result.contacts;
    let message = transfers || receipts || contacts?.added
      ? `${number.format(transfers)} حواله و ${number.format(receipts)} فیش${contacts ? ' و ' + number.format(contacts.added) + ' مخاطب' : ''} اضافه یا بازیابی شدند.`
      : 'مورد جدیدی برای بازیابی وجود نداشت.';
    if (contacts?.skipped) message += ` ${number.format(contacts.skipped)} مخاطب متعارض بدون تغییر باقی ماند.`;
    notify(message);
    return;
  }
  history.replaceState(null, '', '/shops');
  showLogin();
  notify('بازیابی کامل شد. با حساب مدیر کلِ موجود در فایل وارد شوید.');
});
$('#new-shop').addEventListener('click', () => {
  $('#shop-form').reset();
  $('#shop-dialog').showModal();
});
bindForm($('#shop-form'), data => api('shops', data), async () => {
  await loadShops();
  notify('مغازه و حساب ادمین ساخته شد.');
  $('#new-shop').focus();
});
bindForm($('#shop-member-form'), async data => {
  const member = managedMember;
  const editing = Boolean(member.account);
  if (editing && !data.password) delete data.password;
  await api(shopMemberPath(member), data, editing ? 'PATCH' : 'POST');
  return { member, message: editing ? 'مشخصات ' + member.label + ' ذخیره شد.' : 'ادمین مغازه ساخته شد.' };
}, refreshManagedShop);
bindForm($('#shop-member-delete-form'), async () => {
  const member = managedMember;
  await api(shopMemberPath(member), {}, 'DELETE');
  return { member, message: 'دسترسی ' + member.label + ' حذف شد.' };
}, refreshManagedShop);
bindForm($('#login-form'), data => api('login', data), showWorkspace);
bindForm(transferForm, async data => {
  const created = editing === null;
  const result = await (created ? api('transfers?snapshot=1', data) : api('transfers/' + editing, data, 'PATCH'));
  return { ...result, created };
}, async ({ id, created, transfer }) => {
  if (created && workspacePath === '/' && !navigation && selected === null) {
    const url = new URL('/', location.href);
    url.searchParams.set('transfer', id);
    await navigateWorkspace(url, 'push', null, transfer);
    if (selected === id && !desktopKeyboard && (!useAmountKeypad || matchMedia('(pointer: fine)').matches)) {
      $('.receipt-form input[name="amount"]')?.focus();
    }
  } else if (!created && selected === id) await refreshSavedDetail(id);
  else if (workspacePath === '/') await loadTransfers();
});
bindForm(receiptEditForm, async data => {
  const transferId = selected;
  const result = await api('receipts/' + editingReceipt, data, 'PATCH');
  return { ...result, transferId };
}, async ({ id, transferId }) => {
  await refreshSavedDetail(transferId);
  $(`[data-receipt="${id}"]`)?.focus();
});
bindForm($('#delete-form'), async () => {
  const action = deleting;
  if (action.resource === 'registration-checkpoint') {
    await mutateRegistration(action.transferId, {
      registered: false, receiptIds: action.receiptIds, removeCheckpointId: action.receiptId,
    });
  } else if (action.resource === 'receipt-batch') {
    await api('transfers/' + action.transferId + '/receipts/delete', { receiptIds: action.ids });
  } else await api(action.resource + '/' + action.item.id, {}, 'DELETE');
  return action;
}, async action => {
  if (action.resource === 'registration-checkpoint') {
    notify('نشان ثبت در سیستم حذف شد.');
    return;
  }
  if (action.resource === 'receipt-batch') {
    if (selected === action.transferId) {
      changeReceiptSelectionMode(false);
      await refreshSavedDetail(action.transferId);
      $('.receipt-form input[name="amount"]')?.focus();
    }
    return;
  }
  if (action.resource === 'transfers' && selected === action.item.id && resultBackLabels.has(resultBackPath())) {
    history.back();
    return;
  }
  if (action.resource === 'receipts') await refreshSavedDetail(action.item.transfer_id);
  else {
    if (selected === action.item.id) {
      selected = null;
      const url = new URL(location.href);
      url.searchParams.delete('transfer');
      history.replaceState(history.state, '', url);
    }
    await loadTransfers();
  }
  (action.resource === 'receipts' ? $('.receipt-form input') : $('#new-transfer'))?.focus();
});
bindForm(userForm, async data => {
  const mode = userDialogMode;
  if (mode === 'create') await api('users', data);
  if (mode === 'edit') await api('users/' + chosenUser.id, data, 'PATCH');
  if (mode === 'password') await api('users/' + chosenUser.id + '/password', data);
  return mode;
}, async mode => {
  $('#user-search').value = '';
  notify({ create: 'حساب حسابدار ساخته شد.', edit: 'تغییرات حسابدار ذخیره شد.', password: 'رمز حسابدار تغییر کرد.' }[mode]);
  await loadUsers();
  $('#user-search').focus();
});
bindForm($('#user-delete-form'), () => api('users/' + accountantToDelete.id, {}, 'DELETE'), async () => {
  notify('حساب حسابدار حذف شد.');
  await loadUsers();
  $('#user-search').focus();
});
bindForm(contactForm, data => editingContact === null ? api('contacts', data)
  : api('contacts/' + editingContact, data, 'PATCH'), async () => {
  $('#contact-search').value = '';
  await loadContacts();
  $('#contact-search').focus();
});
bindForm($('#contact-delete-form'), () => api('contacts/' + deletingContact, {}, 'DELETE'), async () => {
  await loadContacts();
  $('#contact-search').focus();
});
$('#chat-launch').addEventListener('click', () => navigateWorkspace(new URL('/changes', location.href), 'push'));
$('#changes-refresh').addEventListener('click', async () => {
  const button = $('#changes-refresh');
  if (button.disabled) return;
  button.disabled = true;
  try { await loadRecentChanges(); } catch (issue) { notify(issue.message); }
  finally { button.disabled = false; }
});
for (const [id, delta] of [['trash-refresh', 0], ['trash-prev', -1], ['trash-next', 1]]) {
  $('#' + id).addEventListener('click', async () => {
    if (workspacePath !== '/trash' || liveBusy || navigation) return;
    const generation = sessionGeneration;
    try { await loadTrash(undefined, Math.max(0, trashPage + delta)); }
    catch (issue) { if (generation === sessionGeneration && workspacePath === '/trash') notify(issue.message); }
  });
}
// New desktop shortcuts are registered last, preserving all existing handlers.
if (desktopKeyboard) {
  for (const id of ['new-user', 'new-shop']) {
    const button = $('#' + id);
    const group = node('span', undefined, 'contact-add-control smart-add-control');
    const hint = node('kbd', 'Ctrl', 'ctrl-shortcut');
    hint.dir = 'ltr';
    hint.setAttribute('aria-hidden', 'true');
    button.before(group);
    group.append(hint, button);
    button.title = button.textContent.trim() + ' — کلید Ctrl';
    button.setAttribute('aria-keyshortcuts', 'Control');
  }
  smartKeyboard = setupSmartKeyboard({
    doc: document, win: window,
    getPage: () => !$('#login').hidden ? $('#login')
      : workspaceUser && !navigation && !workspace.hidden ? screens.find(screen => !screen.hidden) : null,
    getOverlay: () => !actions.hidden ? actions : ledgerFilterMenu.open ? ledgerFilterMenu : null,
    receiptSelectionActive: () => selected !== null && receiptSelectionTransfer === selected,
  });
}
sectionGuide = setupSectionGuide({
  doc: document, win: window, desktop: desktopKeyboard,
  getContext: () => workspaceUser && !navigation && !workspace.hidden
    ? { user: workspaceUser, page: screens.find(screen => !screen.hidden)?.id } : null,
  canOpen: canOpenWorkspacePage,
  busy: () => Boolean(navigation || !actions.hidden || ledgerFilterMenu.open),
  navigate: async (guide, { alreadyThere }) => {
    if (!alreadyThere) await navigateWorkspace(new URL(guide.path, location.origin), 'push');
    if (guide.prerequisite && screens.find(screen => !screen.hidden)?.id === guide.prerequisite) {
      notify(guide.prerequisite === 'ledger' ? 'برای مرور آموزش فیش، یکی از حواله‌ها را باز کنید.' : 'برای مرور آموزش گزارش روز، یک تاریخ را انتخاب کنید.');
    }
  },
});
api('me').then(showWorkspace).catch(error => {
  showLogin();
  if (error.status !== 401) notify(error.message);
});

const revision = $('meta[name="checkbot-revision"]')?.content;
if (!revision && 'serviceWorker' in navigator) {
  navigator.serviceWorker.register('/service-worker.js').catch(error => {
    console.warn('Checkbot service worker registration failed.', error);
  });
}
if (revision) {
  async function checkForChanges() {
    try {
      const response = await fetch('/__revision', { signal: AbortSignal.timeout(2000) });
      if (response.ok && await response.text() !== revision) {
        location.reload();
        return;
      }
    } catch {
      // The development server can briefly be offline while restarting.
    }
    setTimeout(checkForChanges, 1000);
  }
  setTimeout(checkForChanges, 1000);
}
