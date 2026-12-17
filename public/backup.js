import { contactKey, normalizeDigits as digits } from './contact-name.js';

const scale = 1000000000n;

function searchAmount(value) {
  const normalized = digits(value).replace(/[,٬\s]/g, '').replace('٫', '.');
  if (!/^\d{1,18}(?:\.\d{1,9})?$/.test(normalized)) return null;
  const [whole, fraction = ''] = normalized.split('.');
  return BigInt(whole) * scale + BigInt(fraction.padEnd(9, '0'));
}

const textMatch = (value, term) => contactKey(digits(value || '')).includes(term);

const englishMonths = new Intl.DateTimeFormat('en-GB', { month: 'long', timeZone: 'UTC' });
const monthNames = Array.from({ length: 12 }, (_, month) => englishMonths.format(Date.UTC(2026, month, 1)));
const tehranOffset = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Tehran', timeZoneName: 'longOffset' });

function legacyTimestamp(text) {
  const [, date = '', time = ''] = digits(text).replace(/[\u200e\u200f]/g, '').split(' · ');
  const [, day, monthName, year] = date.match(/^(\d{1,2}) ([A-Za-z]+) (\d{4})$/) || [];
  const [, hour, minute] = time.match(/^(\d{1,2}):(\d{2})$/) || [];
  const month = monthNames.indexOf(monthName);
  if (!year || hour === undefined || month < 0 || Number(hour) > 23 || Number(minute) > 59) {
    throw new Error('تاریخ یکی از رکوردهای بک‌آپ خوانده نشد.');
  }
  const wall = Date.UTC(Number(year), month, Number(day), Number(hour), Number(minute));
  if (new Date(wall).getUTCDate() !== Number(day)) throw new Error('تاریخ بک‌آپ نامعتبر است.');
  let instant = wall;
  for (let i = 0; i < 2; i++) {
    const offset = tehranOffset.formatToParts(instant).find(part => part.type === 'timeZoneName').value;
    const [, sign, hours, minutes] = offset.match(/^GMT([+-])(\d{2}):(\d{2})$/) || [];
    if (!sign) throw new Error('ساعت بک‌آپ خوانده نشد.');
    instant = wall - (Number(hours) * 60 + Number(minutes)) * 60000 * (sign === '+' ? 1 : -1);
  }
  return new Date(instant).toISOString();
}

function legacyFields(card) {
  return Object.fromEntries([...card.querySelectorAll(':scope > .backup-fields > div')].map(field => {
    const value = field.querySelector('dd')?.textContent.trim();
    return [field.querySelector('dt')?.textContent, value === '—' ? '' : value];
  }));
}

function legacyRecord(title, amountText, createdText, author) {
  const id = Number(digits(title).match(/\d+/)?.[0]);
  const amount = searchAmount(amountText || '');
  if (!Number.isSafeInteger(id) || !id || amount === null || amount <= 0n) throw new Error('شناسه یا مبلغ بک‌آپ نامعتبر است.');
  return { id, amount: String(amount), created: legacyTimestamp(createdText), author: author || '' };
}

function readBackup(html) {
  const documentFragment = document.createElement('template');
  documentFragment.innerHTML = html;
  const embedded = documentFragment.content.querySelector('script[type="application/json"]#checkbot-backup-data');
  if (embedded) {
    const data = JSON.parse(embedded.textContent);
    if (data.version !== 1 || !Array.isArray(data.transfers) || !data.transfers.length
        || data.transfers.some(transfer => !Array.isArray(transfer?.receipts))) {
      throw new Error('قالب یا نسخهٔ بک‌آپ پشتیبانی نمی‌شود.');
    }
    return data;
  }
  const main = documentFragment.content.querySelector('main.backup-results');
  const cards = main?.querySelectorAll(':scope > .backup-entry');
  if (main?.querySelector(':scope > h1')?.textContent !== 'بک‌آپ حواله و فیش چک‌بات' || !cards?.length) {
    throw new Error('این فایل، بک‌آپ HTML چک‌بات نیست.');
  }
  const transfers = [...cards].map(card => {
    const values = legacyFields(card);
    return {
      ...legacyRecord(card.querySelector('header strong')?.textContent || '', values['مبلغ حواله'],
        card.querySelector('header span')?.textContent || '', values['ثبت‌کنندهٔ حواله']),
      sender: values['طرف اول'],
      recipient: values['طرف دوم'],
      description: values['شرح حواله'] || '',
      baabroo: 0,
      heartClosed: 0,
      receipts: [...card.querySelectorAll('.backup-receipt')].map(receipt => {
        const entry = legacyFields(receipt);
        return {
          ...legacyRecord(receipt.querySelector('strong')?.textContent || '', entry['مبلغ فیش'],
            entry['زمان ثبت فیش'] || '', entry['ثبت‌کنندهٔ فیش']),
          note: entry['توضیح فیش'] || '',
          trackingCode: entry['کد پیگیری'] || '',
        };
      }),
    };
  });
  return { version: 0, transfers };
}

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
  readTransfers, contactNameByCode, restore, transferPreview, receiptMessage, datedEntries,
  node, number, dayKey, solarDate, time, weekday,
}) {
  const page = document.querySelector('#backup');
  const inputs = [...page.querySelectorAll('#backup-filters input')];
  const from = page.querySelector('#backup-date-from');
  const to = page.querySelector('#backup-date-to');
  const list = page.querySelector('#backup-results');
  const status = page.querySelector('#backup-status');
  const clearButton = page.querySelector('#backup-clear');
  const importDialog = document.querySelector('#backup-import-dialog');
  const importForm = document.querySelector('#backup-import-form');
  const importFile = document.querySelector('#backup-import-file');
  const importPreview = document.querySelector('#backup-import-preview');
  const importError = document.querySelector('#backup-import-error');
  const importSubmit = document.querySelector('#backup-import-submit');
  const importResult = document.querySelector('#backup-import-result');
  let transfers = [];
  let loaded = false;
  let pendingImport = null;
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

  document.querySelector('#backup-import').addEventListener('click', () => {
    importForm.reset();
    pendingImport = null;
    importPreview.hidden = true;
    importError.hidden = true;
    importSubmit.disabled = true;
    importDialog.showModal();
  });
  importFile.addEventListener('change', async () => {
    const [file] = importFile.files;
    pendingImport = null;
    importSubmit.disabled = true;
    importPreview.hidden = true;
    importError.hidden = true;
    if (!file) return;
    try {
      if (file.size > 30 * 1024 * 1024) throw new Error('فایل بک‌آپ از ۳۰ مگابایت بزرگ‌تر است.');
      const source = await file.text();
      if (!importDialog.open || importFile.files[0] !== file) return;
      const data = readBackup(source);
      if (new Blob([JSON.stringify(data)]).size > 12 * 1024 * 1024) {
        throw new Error('حجم داده‌های بک‌آپ بیش از حد است. از خروجی‌های کوچک‌تر استفاده کنید.');
      }
      pendingImport = data;
      const receipts = data.transfers.reduce((count, transfer) => count + transfer.receipts.length, 0);
      importPreview.textContent = `${number.format(data.transfers.length)} حواله و ${number.format(receipts)} فیش آمادهٔ ورود است.`;
      importPreview.hidden = false;
      importSubmit.disabled = false;
    } catch (issue) {
      importError.textContent = issue instanceof SyntaxError ? 'داده‌های فایل بک‌آپ خوانده نشد.' : issue.message;
      importError.hidden = false;
    }
  });
  importForm.addEventListener('submit', async event => {
    event.preventDefault();
    if (!pendingImport || importSubmit.disabled) return;
    importSubmit.disabled = true;
    importFile.disabled = true;
    importError.hidden = true;
    try {
      const result = await restore(pendingImport);
      const describe = (label, count) => `${label} · ${number.format(count.added)} اضافه شد، ${number.format(count.restored)} برگشت، ${number.format(count.existing)} از قبل موجود بود.`;
      importResult.textContent = describe('حواله', result.transfers) + ' ' + describe('فیش', result.receipts);
      importResult.hidden = false;
      pendingImport = null;
      importDialog.close();
      try {
        transfers = await readTransfers();
        loaded = true;
        render();
      } catch {
        importResult.textContent += ' برای دیدن نتایج تازه، صفحه را بازخوانی کنید.';
      }
    } catch (issue) {
      importError.textContent = issue.message;
      importError.hidden = false;
    } finally {
      importFile.disabled = false;
      importSubmit.disabled = !pendingImport;
    }
  });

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
      pendingImport = null;
      importForm.reset();
      importResult.hidden = true;
      clear();
    },
  };
}
