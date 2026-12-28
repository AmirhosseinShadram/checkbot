// Desktop-only fallbacks. Existing transfer, receipt and contact handlers run first.
const controlSelector = 'a[href], button, input:not([type="hidden"]), select, textarea, summary';
const batchControls = '#receipt-selection-actions button, #conversation .receipt-select-checkbox';
const legacyPages = new Set(['ledger', 'detail', 'contacts']);
const legacyDialogs = new Set(['transfer-dialog', 'contact-dialog', 'delete-dialog']);
const searchFields = {
  contacts: '#contact-search', users: '#user-search',
  daily: '#daily-search-form input[type="search"]',
  backup: '#backup-filters input[type="search"]', 'contact-picker': '#picker-search',
};
const createButtons = { users: '#new-user', shops: '#new-shop' };
const rowGroups = {
  checklist: ['.daily-checklist-row', ':scope > button'],
  trash: ['.trash-card', ':scope > .trash-restore'],
  users: ['#user-list > .person', ':scope > .person-controls > button'],
  shops: ['#shop-list .person', ':scope > .person-controls > button, :scope > .shop-accountants > summary'],
  backup: ['.backup-screen-entry', ':scope > .backup-transfer-link, :scope > details > summary'],
  daily: ['.daily-transfer-card', ':scope > .backup-transfer-link, :scope > details > summary'],
  'report-day': ['.report-transfer', ':scope > .report-transfer-link, :scope > details > summary'],
  followups: ['.followup-entry', ':scope > .daily-transfer, :scope > .settings-actions > button'],
};
const arrows = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']);
const plain = event => !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey;
const editing = target => target.closest?.('input, textarea, select, [contenteditable], [role="textbox"]');

function available(element) {
  if (!element || element.matches(':disabled, [aria-disabled="true"]') || element.tabIndex < 0
      || element.closest('[hidden], [inert], [aria-hidden="true"], dialog:not([open]), [role="listbox"]')
      || !element.getClientRects().length) return false;
  // A closed details element exposes only its first summary, not its contents.
  for (let details = element.closest('details:not([open])'); details; details = details.parentElement?.closest('details:not([open])')) {
    if (!details.querySelector(':scope > summary')?.contains(element)) return false;
  }
  return true;
}
function visibleControls(scope, selector = controlSelector) {
  return [...scope.querySelectorAll(selector)].filter(available);
}
function moveFocus(element) {
  element.focus({ preventScroll: true });
  element.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}
function clamp(index, length) {
  return Math.max(0, Math.min(length - 1, index));
}
function step(scope, target, direction, selector = controlSelector) {
  const controls = [...scope.querySelectorAll(selector)];
  const current = controls.indexOf(target);
  // Check only the next candidates rather than measuring every control in a long list.
  const start = current < 0 ? (direction > 0 ? 0 : controls.length - 1) : current + direction;
  for (let index = start; index >= 0 && index < controls.length; index += direction) {
    if (available(controls[index])) return controls[index];
  }
  return current >= 0 && available(target) ? target : null;
}

// Move vertically between rows, keeping the currently selected action (e.g. tick/name).
// Horizontal arrows can still move between that row's actions.
function rowStep(scope, target, direction) {
  const group = rowGroups[scope.id];
  if (!group) return null;
  const [rowSelector, actionSelector] = group;
  const row = target.closest(rowSelector);
  if (!row || !scope.contains(row)) return null;
  const actions = visibleControls(row, actionSelector);
  const column = actions.indexOf(target);
  if (column < 0) return null;
  const rows = [...scope.querySelectorAll(rowSelector)];
  const current = rows.indexOf(row);
  if (current < 0) return null;
  for (let index = current + direction; index >= 0 && index < rows.length; index += direction) {
    const next = visibleControls(rows[index], actionSelector);
    if (next.length) return next[Math.min(column, next.length - 1)];
  }
  return target;
}

function deleteControl(page, target) {
  if (page.id === 'contacts') {
    const row = target.closest('.contact-row');
    return row && (target === row || target.matches('[data-contact-action="edit"]'))
      ? row.querySelector('[data-contact-action="delete"]') : null;
  }
  if (page.id !== 'users' && page.id !== 'shops') return null;
  const row = target.closest('.person');
  const edit = row?.querySelector(':scope > .person-controls > button:first-child');
  // Do not interpret Delete on password, search, text, or unrelated controls.
  return edit === target ? row.querySelector(':scope > .person-controls > button.danger-text') : null;
}

export function setupSmartKeyboard({ doc, win, getPage, getOverlay, receiptSelectionActive = () => false }) {
  let pendingControl = null;
  const openDialog = target => target.closest?.('dialog[open]');
  const anyDialog = () => doc.querySelector('dialog[open]');
  const currentPage = () => getPage();
  const resetControl = () => { pendingControl = null; };
  const creation = () => {
    if (anyDialog() || getOverlay()) return null;
    const page = currentPage();
    const selector = page && createButtons[page.id];
    const button = selector && page.querySelector(selector);
    return available(button) ? { page, button } : null;
  };

  // Act only after a bare Ctrl is released, never on Ctrl+C/V/F/etc.
  doc.addEventListener('keydown', event => {
    if (event.key !== 'Control') return resetControl();
    if (event.repeat) return;
    pendingControl = !event.defaultPrevented && !event.isComposing && !event.altKey
      && !event.metaKey && !event.shiftKey && creation();
  }, { capture: true });
  doc.addEventListener('keyup', event => {
    if (event.key !== 'Control') return;
    const pending = pendingControl;
    resetControl();
    if (!pending || event.defaultPrevented || event.isComposing || !plain(event)) return;
    const now = creation();
    if (now?.page === pending.page && now.button === pending.button) now.button.click();
  });
  doc.addEventListener('pointerdown', resetControl, { capture: true });
  win.addEventListener('blur', resetControl);

  // A fallback runs after the app's existing specialized handlers, not instead of them.
  doc.addEventListener('keydown', event => {
    if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
    const find = event.ctrlKey && !event.altKey && !event.shiftKey && !event.metaKey
      && (event.key.toLowerCase() === 'f' || event.code === 'KeyF');
    if (!find && (!plain(event) || (!arrows.has(event.key) && !['Enter', 'Delete'].includes(event.key)))) return;
    const target = event.target;
    if (!target?.closest) return;
    const dialog = openDialog(target);
    const overlay = getOverlay();
    const page = currentPage();
    if (anyDialog() && !dialog) return; // never route keys behind a modal
    if (!dialog && overlay && !overlay.contains(target)) return;

    // Ctrl+F is contextual only on pages with an actual search box.
    if (find) {
      const owner = dialog || (!overlay && page);
      const selector = owner && searchFields[owner.id];
      const search = selector && visibleControls(owner, selector)[0];
      if (search) {
        event.preventDefault();
        if (!event.repeat) moveFocus(search);
      }
      return;
    }
    // Delete uses the existing confirmation-opening button, never a delete API.
    if (event.key === 'Delete' && !dialog && !overlay && page?.contains(target) && !editing(target)) {
      const remove = deleteControl(page, target);
      if (available(remove)) {
        event.preventDefault();
        if (!event.repeat) remove.click();
      }
      return;
    }

    const nav = !dialog && !overlay && page && page.id !== 'login' && target.closest('.workspace-nav');
    const scope = dialog || overlay || nav || page;
    const batch = scope?.id === 'detail' && receiptSelectionActive();
    if (!scope || legacyDialogs.has(scope.id) || (legacyPages.has(scope.id) && !batch)
        || (!scope.contains(target) && target !== doc.body)) return;
    if (batch && target !== doc.body && target !== scope && !target.matches(batchControls)) return;

    const isEditor = editing(target);
    const isControl = target.matches(controlSelector) && available(target);
    if (event.key === 'Enter') {
      // No repeat can activate another control after a dialog opens or closes.
      if (event.repeat && (isControl || isEditor)) {
        event.preventDefault();
      } else if (isControl && target.matches('button, a[href], summary, input[type="checkbox"]')) {
        event.preventDefault();
        target.click();
      }
      // Text inputs keep normal form submission and validation. Tab is native.
      return;
    }
    if (!arrows.has(event.key)) return;
    const vertical = event.key === 'ArrowUp' || event.key === 'ArrowDown';
    // Never overrule native widgets, caret movement, multiline inputs or suggestions.
    if (target.closest('textarea, select, [contenteditable], [role="textbox"], input[type="radio"], input[type="number"], input[type="range"], input[type="date"], input[type="time"], input[type="file"]')
        || (isEditor && !vertical && !target.matches('input[type="checkbox"]'))
        || (target.getAttribute('aria-expanded') === 'true' && target.matches('[role="combobox"]'))) return;
    const rtl = win.getComputedStyle(scope).direction === 'rtl';
    const direction = event.key === 'ArrowDown' || event.key === (rtl ? 'ArrowLeft' : 'ArrowRight') ? 1 : -1;
    let next;
    const calendarDay = scope.id === 'report-calendar' && target.matches('#report-calendar-days button[data-day]');
    if (calendarDay) {
      const days = visibleControls(scope, '#report-calendar-days button[data-day]');
      next = days[clamp(days.indexOf(target) + direction * (vertical ? 7 : 1), days.length)];
    } else {
      next = vertical ? rowStep(scope, target, direction) : null;
      if (!next) next = step(scope, target, direction, batch ? batchControls : controlSelector);
    }
    if (!next) return;
    event.preventDefault();
    moveFocus(next);
  });

  // Live updates may replace result cards. Restore only the identical control
  // when focus was lost, never steal focus from another field or a new dialog.
  function rememberFocus() {
    const page = currentPage();
    const element = doc.activeElement;
    if (!page || legacyPages.has(page.id) || !page.contains(element) || anyDialog()) return null;
    let selector, key;
    if (element.matches('a[data-result-transfer]')) {
      selector = 'a[data-result-transfer]';
      key = item => JSON.stringify([item.dataset.resultTransfer, item.dataset.resultReceipt || '']);
    } else if (element.matches('.report-day[data-day]')) {
      selector = '.report-day[data-day]';
      key = item => item.dataset.day;
    } else if (page.id === 'trash' && element.matches('button[data-trash-key]')) {
      selector = 'button[data-trash-key]';
      key = item => item.dataset.trashKey;
    } else if (page.id === 'users' && element.matches('button[data-user-action]')) {
      selector = 'button[data-user-action]';
      key = item => JSON.stringify([item.closest('[data-user-id]')?.dataset.userId, item.dataset.userAction]);
    }
    return key ? { page, element, selector, key, value: key(element) } : null;
  }
  function restoreFocus(saved) {
    if (!saved || saved.element.isConnected || doc.activeElement !== doc.body
        || currentPage() !== saved.page || anyDialog() || getOverlay()) return;
    const matches = [...saved.page.querySelectorAll(saved.selector)]
      .filter(item => saved.key(item) === saved.value && available(item));
    if (matches.length === 1) matches[0].focus({ preventScroll: true });
  }
  return { rememberFocus, restoreFocus };
}
