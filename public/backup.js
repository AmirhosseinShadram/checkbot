import { contactKey, normalizeDigits as digits } from './contact-name.js';

const scale = 1000000000n;

function searchAmount(value) {
  const normalized = digits(value).replace(/[,٬\s]/g, '').replace('٫', '.');
  if (!/^\d{1,18}(?:\.\d{1,9})?$/.test(normalized)) return null;
  const [whole, fraction = ''] = normalized.split('.');
  return BigInt(whole) * scale + BigInt(fraction.padEnd(9, '0'));
}

const textMatch = (value, term) => contactKey(digits(value || '')).includes(term);

const telegramVersion = new URLSearchParams(location.hash.slice(1)).get('tgWebAppVersion');

export function telegramDownloadBridge() {
  const webApp = window.Telegram?.WebApp;
  if (webApp?.initData && typeof webApp.openLink === 'function') {
    return {
      open: url => webApp.openLink(url),
      download: (url, filename) => {
        if (typeof webApp.downloadFile === 'function' && webApp.isVersionAtLeast('8.0')) {
          webApp.downloadFile({ url, file_name: filename });
          return true;
        }
        return false;
      },
    };
  }
  const proxy = window.TelegramWebviewProxy;
  let post;
  if (typeof proxy?.postEvent === 'function') {
    post = (type, data) => proxy.postEvent(type, JSON.stringify(data));
  } else if (telegramVersion && typeof window.external?.notify === 'function') {
    post = (eventType, data) => window.external.notify(JSON.stringify({ eventType, eventData: data }));
  }
  if (!post) return null;
  return {
    open: url => post('web_app_open_link', { url }),
    download: (url, filename) => {
      if (!telegramVersion || Number.parseInt(telegramVersion, 10) >= 8) {
        post('web_app_request_file_download', { url, file_name: filename });
        return true;
      }
      return false;
    },
  };
}

export function createBackup({
  readTransfers, contactNameByCode, transferPreview, receiptMessage, datedEntries,
  node, number, dayKey, solarDate, time, weekday,
}) {
  const page = document.querySelector('#backup');
  const inputs = [...page.querySelectorAll('#backup-filters input')];
  const from = page.querySelector('#backup-date-from');
  const to = page.querySelector('#backup-date-to');
  const list = page.querySelector('#backup-results');
  const status = page.querySelector('#backup-status');
  const clearButton = page.querySelector('#backup-clear');
  let transfers = [];
  let loaded = false;
  let renderedQuery;

  function resultDate(created) {
    const date = new Date(created);
    return weekday.format(date) + ' ' + solarDate.format(date);
  }

  function receiptCards(transfer, matchedReceipts, highlighted) {
    return datedEntries(transfer.receipts, receipt => {
      const entry = node('div', undefined, 'receipt');
      const matched = matchedReceipts?.has(receipt.id);
      if (matched) entry.classList.add('backup-receipt-match');
      entry.append(receiptMessage(receipt, {
        highlightAmount: matched && highlighted.receiptAmount,
        highlightTracking: matched && highlighted.tracking,
      }));
      return entry;
    }, dayKey.format(new Date(transfer.created)));
  }

  function resultCard({ transfer, matchedReceipts }, highlighted, priorReceiptState) {
    const section = node('article', undefined, 'backup-entry backup-screen-entry');
    const date = node('time');
    date.dateTime = transfer.created;
    const solar = resultDate(transfer.created);
    date.append(highlighted.date ? node('mark', solar, 'transfer-search-match') : solar,
      ' · ', time.format(new Date(transfer.created)));
    const preview = transferPreview(transfer, { highlighted, timestamp: date, interactive: false });
    preview.classList.add('backup-transfer-preview');
    const open = node('a', undefined, 'backup-transfer-link');
    open.id = 'backup-transfer-' + transfer.id;
    open.dataset.resultTransfer = transfer.id;
    open.href = '/?transfer=' + transfer.id;
    open.append(preview);
    section.append(open);

    if (transfer.receipts.length) {
      const details = node('details', undefined, 'report-receipts backup-result-receipts');
      details.dataset.transferId = transfer.id;
      details.open = priorReceiptState.get(String(transfer.id)) ?? Boolean(matchedReceipts?.size);
      const summary = node('summary', undefined, 'report-card-footer');
      if (matchedReceipts?.size) {
        summary.append(node('span', number.format(matchedReceipts.size) + ' فیش منطبق', 'backup-match-label'));
      }
      summary.append(node('span', number.format(transfer.receipts.length) + ' فیش', 'report-receipt-count'));
      const receipts = node('div', undefined, 'report-receipt-list');
      receipts.append(receiptCards(transfer, matchedReceipts, highlighted));
      details.append(summary, receipts);
      section.append(details);
    } else {
      section.append(node('p', 'بدون فیش', 'report-card-footer backup-no-receipts'));
    }
    return section;
  }

  function partyFilter(field, value) {
    const selected = page.querySelector(`[name="${field}"]`).dataset.selectedContact;
    const name = selected === value ? selected : contactNameByCode(value);
    const term = contactKey(digits(name ?? value));
    const matches = name === undefined ? party => textMatch(party, term)
      : party => contactKey(digits(party)) === term;
    return { term, matches };
  }

  function render() {
    const filters = Object.fromEntries(inputs.map(input => [input.name, input.value.trim()]));
    const start = from.dataset.day || '';
    const end = to.dataset.day || '';
    const sender = partyFilter('sender', filters.sender);
    const recipient = partyFilter('recipient', filters.recipient);
    const description = contactKey(digits(filters.description));
    const tracking = contactKey(digits(filters.trackingCode));
    const transferAmount = filters.transferAmount ? searchAmount(filters.transferAmount) : undefined;
    const receiptAmount = filters.receiptAmount ? searchAmount(filters.receiptAmount) : undefined;
    const reversed = Boolean(start && end && start > end);
    const invalidTransfer = transferAmount === null;
    const invalidReceipt = receiptAmount === null;
    const receiptFilter = Boolean(tracking) || receiptAmount !== undefined;
    const hasFilter = Boolean(start || end || sender.term || recipient.term || description || receiptFilter
      || transferAmount !== undefined);
    from.setAttribute('aria-invalid', String(reversed));
    to.setAttribute('aria-invalid', String(reversed));
    page.querySelector('[name="transferAmount"]').setAttribute('aria-invalid', String(invalidTransfer));
    page.querySelector('[name="receiptAmount"]').setAttribute('aria-invalid', String(invalidReceipt));
    clearButton.disabled = !(start || end || Object.values(filters).some(Boolean));
    const query = JSON.stringify([start, end, filters]);
    const priorReceiptState = new Map(query === renderedQuery
      ? [...list.querySelectorAll('.backup-result-receipts')].map(details => [details.dataset.transferId, details.open])
      : []);
    renderedQuery = query;
    const matches = [];
    list.replaceChildren();
    if (!loaded) {
      status.textContent = '';
      return;
    }
    if (!hasFilter) {
      status.textContent = 'برای دیدن حواله‌ها، یک فیلتر وارد کنید.';
      return;
    }
    if (reversed || invalidTransfer || invalidReceipt) {
      status.textContent = reversed ? 'تاریخ شروع نباید بعد از تاریخ پایان باشد.' : 'مبلغ جست‌وجو را به‌صورت عدد وارد کنید.';
      return;
    }
    for (const transfer of transfers) {
      const day = dayKey.format(new Date(transfer.created));
      if ((start && day < start) || (end && day > end)) continue;
      if (!sender.matches(transfer.sender) || !recipient.matches(transfer.recipient)
          || !textMatch(transfer.description, description)) continue;
      if (transferAmount !== undefined && BigInt(transfer.amount) !== transferAmount) continue;
      let matchedReceipts;
      if (receiptFilter) {
        matchedReceipts = new Set(transfer.receipts.filter(receipt => textMatch(receipt.tracking_code, tracking)
          && (receiptAmount === undefined || BigInt(receipt.amount) === receiptAmount)).map(receipt => receipt.id));
        if (!matchedReceipts.size) continue;
      }
      matches.push({ transfer, matchedReceipts });
    }
    const fragment = document.createDocumentFragment();
    const highlighted = {
      sender: sender.term, recipient: recipient.term, description, tracking,
      date: Boolean(start || end),
      transferAmount: transferAmount !== undefined,
      receiptAmount: receiptAmount !== undefined,
    };
    for (const match of matches) fragment.append(resultCard(match, highlighted, priorReceiptState));
    list.append(fragment);
    status.textContent = matches.length ? `${number.format(matches.length)} حواله` : 'حواله‌ای مطابق فیلترها پیدا نشد.';
  }

  for (const input of inputs) input.addEventListener('input', render);
  function clear() {
    for (const input of inputs) {
      input.value = '';
      delete input.dataset.selectedContact;
    }
    render();
  }
  return {
    async load(signal) {
      transfers = await readTransfers(signal);
      loaded = true;
      render();
    },
    render,
    clear,
    reset() {
      transfers = [];
      loaded = false;
      clear();
    },
  };
}
