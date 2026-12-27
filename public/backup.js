import { contactKey, normalizeDigits as digits, wordPrefixMatch } from './contact-name.js';

const scale = 1000000000n;

function searchAmount(value) {
  const normalized = digits(value).replace(/[,٬\s]/g, '').replace('٫', '.');
  if (!/^\d{1,18}(?:\.\d{1,9})?$/.test(normalized)) return null;
  const [whole, fraction = ''] = normalized.split('.');
  return BigInt(whole) * scale + BigInt(fraction.padEnd(9, '0'));
}

const textMatch = (value, term) => contactKey(digits(value || '')).includes(term);
const prefixMatch = (value, term) => wordPrefixMatch(contactKey(digits(value || '')), term);

const offlineStyle = `
*{box-sizing:border-box}
body{margin:0;background:#eef3f5;color:#172d3a;font:16px/1.75 Shabnam,Tahoma,"Segoe UI",sans-serif}
main{max-width:830px;margin:clamp(12px,4vw,32px) auto;padding:0 clamp(10px,3.5vw,24px) 30px}
h1,h2,h3,p,dl,dd{margin:0}
time,bdi{font-variant-numeric:tabular-nums}
.document-header{background:#193649;color:#fff;border-radius:18px;padding:20px clamp(15px,4vw,32px);overflow-wrap:anywhere}
.document-header h1{font-size:clamp(1.45rem,4vw,2rem);line-height:1.45}
.document-header p{margin-top:4px;color:#d2e1eb}
.document-counts,.receipt-heading{display:flex;align-items:baseline;justify-content:space-between;gap:6px 14px;flex-wrap:wrap}
.document-counts{justify-content:start;margin-top:15px}
.document-counts span{background:#294b60;border-radius:999px;padding:3px 13px;font-size:.9rem}
.day{margin-top:26px}
.day > summary,.receipts > summary{cursor:pointer;color:#2d4d5d}
.day > summary{margin:0 2px 10px;padding:3px 2px;border-bottom:1px solid #c6d7df}
.day h2{display:inline;font-size:.95rem}
.day > summary:hover,.receipts > summary:hover{color:#14526a}
.transfer-card{margin-bottom:14px;border:1px solid #ccdbe3;border-radius:16px;background:#fff;overflow-wrap:anywhere;box-shadow:0 4px 14px #213f4f0d}
.transfer-card.is-followup-pending{border-color:#c78891;background:linear-gradient(140deg,#f6dce0,#fff 85%)}
.transfer-card.is-system-registered{border-color:#368759;box-shadow:inset 0 0 0 1px #368759}
.transfer-card.is-system-registered:not(.is-followup-pending){background:linear-gradient(140deg,#e1f3e9,#fff 85%)}
.system-registered-status{color:#21573f;font-size:.85rem;font-weight:700}
.followup-status{margin-bottom:6px;color:#873e4b;font-size:.85rem;font-weight:700}
.transfer-body,.receipts{padding:14px clamp(12px,3vw,21px)}
.transfer-heading{display:grid;grid-template-columns:minmax(0,1fr) minmax(7.5rem,auto);align-items:start;gap:10px 16px}
.transfer-amount{display:grid;justify-items:start;gap:2px;padding:5px 10px;background:#fbf0d9;border:1px solid #efdeba;border-radius:9px;color:#694716;font-size:.82rem}
.transfer-amount bdi{font-size:1.4rem;font-weight:700;line-height:1.3;text-align:start}
.parties{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:9px}
.parties > div{border-inline-start:2px solid #9ec8d6;padding-inline-start:9px}
.parties dt,.transfer-description span{font-size:.82rem;color:#425e6c}
.parties dd{font-weight:700;font-size:1.06rem;line-height:1.5}
.transfer-description{margin-top:10px;white-space:pre-wrap}
.transfer-description span{margin-inline-end:7px}
.record-meta{margin-top:7px;color:#425e6c;font-size:.82rem}
.receipts{border-top:1px solid #dde8ed;background:#f6f9fb;border-radius:0 0 16px 16px}
.receipts > summary{font-size:.93rem;font-weight:700}
.receipts[open] > summary{margin-bottom:7px}
.receipts .no-receipts{margin:0;color:#435f70;font-size:.85rem;font-weight:400}
.receipt-list{list-style:none;padding:0;margin:0;display:grid;gap:7px}
.receipt-row{padding:7px 11px;border:1px solid #d5e1e7;border-radius:9px;background:#fff}
.receipt-row .record-meta{margin-top:1px}
.receipt-row strong{color:#14526a}
.receipt-description{color:#344e60}
.receipt-note{white-space:pre-wrap}
@media(max-width:440px){
  .transfer-heading{grid-template-columns:minmax(0,1fr)}
  .transfer-amount{grid-row:1;justify-self:start}
}
@media print{
  body,main,.document-header,.receipts,.receipt-row,.transfer-amount{background:#fff;color:#171717}
  main{max-width:none;margin:0;padding:0}
  .document-header{border:1px solid #bbb}
  .document-header p,.document-counts span{color:#344e60;background:none}
  .transfer-card{box-shadow:none}
  .day > summary,.receipts > summary,.transfer-heading{break-after:avoid}
  details::details-content{content-visibility:visible}
  summary{list-style:none}
  .transfer-body,.receipt-row{break-inside:avoid}
}
`;

async function backupFont(path, weight) {
  const response = await fetch(path);
  if (!response.ok) throw new Error('Font unavailable');
  const blob = await response.blob();
  const data = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
  return `@font-face{font-family:Shabnam;src:url("${data}") format("woff2");font-weight:${weight};font-display:swap}`;
}

async function offlineFonts() {
  const [regular, bold, license] = await Promise.all([
    backupFont('/fonts/Shabnam.woff2', 400),
    backupFont('/fonts/Shabnam-Bold.woff2', 700),
    fetch('/fonts/Shabnam-LICENSE.txt'),
  ]);
  if (!license.ok) throw new Error('Font license unavailable');
  const notice = (await license.text()).replace(/\*\//g, '* /');
  return `/*\n${notice}\n*/\n${regular}\n${bold}`;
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
  mergeLiveTransfers,
  readTransfers, contactNameByCode, transferPreview, receiptMessage, datedEntries,
  node, money, number, dayKey, solarDate, time, weekday,
}) {
  const page = document.querySelector('#backup');
  const inputs = [...page.querySelectorAll('#backup-filters input')];
  const from = page.querySelector('#backup-date-from');
  const to = page.querySelector('#backup-date-to');
  const list = page.querySelector('#backup-results');
  const status = page.querySelector('#backup-status');
  const exportButton = page.querySelector('#search-report-download');
  const exportStatus = page.querySelector('#search-report-download-status');
  const clearButton = page.querySelector('#backup-clear');
  let transfers = [];
  let loaded = false;
  let matches = [];
  let embeddedFonts;
  let downloadTask;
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
        highlightDescription: matched && highlighted.receiptDescription,
      }));
      return entry;
    }, dayKey.format(new Date(transfer.created)));
  }

  function resultCard({ transfer, matchedReceipts }, highlighted, priorReceiptState) {
    const section = node('article', undefined, 'backup-entry backup-screen-entry');
    section.classList.toggle('is-system-registered', Boolean(transfer.system_registered));
    section.classList.toggle('is-followup-pending', Boolean(transfer.followup_pending));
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
    const matches = name === undefined ? party => prefixMatch(party, term)
      : party => contactKey(digits(party)) === term;
    return { term, matches };
  }

  function render() {
    const filters = Object.fromEntries(inputs.map(input => [
      input.name, input.type === 'checkbox' ? input.checked : input.value.trim(),
    ]));
    const start = from.dataset.day || '';
    const end = to.dataset.day || '';
    const sender = partyFilter('sender', filters.sender);
    const recipient = partyFilter('recipient', filters.recipient);
    const description = contactKey(digits(filters.description));
    const receiptDescription = contactKey(digits(filters.receiptDescription));
    const transferAmount = filters.transferAmount ? searchAmount(filters.transferAmount) : undefined;
    const receiptAmount = filters.receiptAmount ? searchAmount(filters.receiptAmount) : undefined;
    const reversed = Boolean(start && end && start > end);
    const invalidTransfer = transferAmount === null;
    const invalidReceipt = receiptAmount === null;
    const receiptFilter = Boolean(receiptDescription) || receiptAmount !== undefined;
    const hasFilter = Boolean(start || end || sender.term || recipient.term || description || filters.pendingOnly || receiptFilter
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
    matches = [];
    exportButton.disabled = true;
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
      if (filters.pendingOnly && !transfer.followup_pending) continue;
      const day = dayKey.format(new Date(transfer.created));
      if ((start && day < start) || (end && day > end)) continue;
      if (!sender.matches(transfer.sender) || !recipient.matches(transfer.recipient)
          || !prefixMatch(transfer.description, description)) continue;
      if (transferAmount !== undefined && BigInt(transfer.amount) !== transferAmount) continue;
      let matchedReceipts;
      if (receiptFilter) {
        matchedReceipts = new Set(transfer.receipts.filter(receipt => textMatch(receipt.tracking_code, receiptDescription)
          && (receiptAmount === undefined || BigInt(receipt.amount) === receiptAmount)).map(receipt => receipt.id));
        if (!matchedReceipts.size) continue;
      }
      matches.push({ transfer, matchedReceipts });
    }
    const fragment = document.createDocumentFragment();
    const highlighted = {
      sender: sender.term, recipient: recipient.term, description, receiptDescription,
      date: Boolean(start || end),
      transferAmount: transferAmount !== undefined,
      receiptAmount: receiptAmount !== undefined,
    };
    for (const match of matches) fragment.append(resultCard(match, highlighted, priorReceiptState));
    list.append(fragment);
    exportButton.disabled = Boolean(downloadTask) || matches.length === 0;
    status.textContent = matches.length ? `${number.format(matches.length)} حواله` : 'حواله‌ای مطابق فیلترها پیدا نشد.';
  }

  function recordTime(record, includeDate = false) {
    const display = includeDate ? resultDate(record.created) + ' · ' + time.format(new Date(record.created)) : time.format(new Date(record.created));
    const stamp = node('time', display);
    stamp.dateTime = record.created;
    const metadata = node('p', undefined, 'record-meta');
    metadata.append(stamp);
    if (record.author) metadata.append(' · ', node('bdi', record.author));
    return metadata;
  }

  function field(label, value) {
    const row = node('div');
    row.append(node('dt', label), node('dd', value || '—'));
    return row;
  }

  function exportCard({ transfer, matchedReceipts }) {
    const card = node('article', undefined, 'transfer-card');
    const body = node('div', undefined, 'transfer-body');
    if (transfer.followup_pending) {
      card.classList.add('is-followup-pending');
      body.append(node('p', 'پیگیری بلاتکلیف', 'followup-status'));
    }
    if (transfer.system_registered) {
      card.classList.add('is-system-registered');
      body.append(node('p', '✓ ثبت‌شده در سیستم', 'system-registered-status'));
    }
    const heading = node('header', undefined, 'transfer-heading');
    const parties = node('dl', undefined, 'parties');
    parties.append(field('طرف اول', transfer.sender), field('طرف دوم', transfer.recipient));
    const amount = node('p', 'مبلغ حواله', 'transfer-amount');
    amount.append(node('bdi', money(transfer.amount)));
    heading.append(parties, amount);
    body.append(heading);
    if (transfer.description) {
      const description = node('p', undefined, 'transfer-description');
      description.append(node('span', 'شرح حواله'), node('bdi', transfer.description));
      body.append(description);
    }
    body.append(recordTime(transfer));

    const receipts = node(transfer.receipts.length ? 'details' : 'div', undefined, 'receipts');
    if (transfer.receipts.length) {
      receipts.open = Boolean(matchedReceipts?.size);
      receipts.append(node('summary', number.format(transfer.receipts.length) + ' فیش'));
      const list = node('ul', undefined, 'receipt-list');
      const transferDay = dayKey.format(new Date(transfer.created));
      for (const receipt of transfer.receipts) {
        const row = node('li', undefined, 'receipt-row');
        const main = node('div', undefined, 'receipt-heading');
        const receiptAmount = node('strong');
        receiptAmount.append(node('bdi', money(receipt.amount)));
        main.append(receiptAmount);
        if (receipt.tracking_code) {
          const description = node('bdi', receipt.tracking_code, 'receipt-description');
          main.append(description);
        }
        row.append(main);
        const receiptDay = dayKey.format(new Date(receipt.created));
        row.append(recordTime(receipt, receiptDay !== transferDay));
        if (receipt.note) row.append(node('p', receipt.note, 'receipt-note'));
        list.append(row);
      }
      receipts.append(list);
    } else {
      receipts.append(node('p', 'فیشی برای این حواله ثبت نشده است.', 'no-receipts'));
    }
    card.append(body, receipts);
    return card;
  }

  async function downloadReport(matches, filename, title, scope, signal) {
    if (!matches.length) return;
    const contents = node('main');
    const header = node('header', undefined, 'document-header');
    const counts = node('div', undefined, 'document-counts');
    const receiptCount = matches.reduce((sum, { transfer }) => sum + transfer.receipts.length, 0);
    counts.append(node('span', number.format(matches.length) + ' حواله'), node('span', number.format(receiptCount) + ' فیش'));
    header.append(node('h1', title), node('p', scope), counts);
    contents.append(header);
    const days = new Map();
    for (const match of matches) {
      const day = dayKey.format(new Date(match.transfer.created));
      if (!days.has(day)) {
        const section = node('details', undefined, 'day');
        const summary = node('summary');
        summary.append(node('h2', resultDate(match.transfer.created)));
        section.append(summary);
        days.set(day, section);
        contents.append(section);
      }
      days.get(day).append(exportCard(match));
    }
    embeddedFonts ??= offlineFonts().catch(() => {
      embeddedFonts = undefined;
      return '';
    });
    const fonts = await embeddedFonts;
    const html = `<!doctype html><html lang="fa" dir="rtl"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>گزارش چک‌بات</title>
<style>${fonts}\n${offlineStyle}</style></head><body>${contents.outerHTML}</body></html>`;
    signal.throwIfAborted();
    const file = new Blob([html], { type: 'text/html;charset=utf-8' });
    const telegram = telegramDownloadBridge();
    if (telegram) {
      const response = await fetch('/api/backup/download', {
        method: 'POST',
        headers: { 'X-Backup-Filename': filename },
        body: file,
        signal,
      });
      const result = await response.json().catch(() => null);
      signal.throwIfAborted();
      if (!response.ok || !result?.path) {
        throw new Error(result?.error || 'لینک دانلود گزارش آماده نشد. دوباره تلاش کنید.');
      }
      const url = new URL(result.path, location.origin).href;
      const link = node('a', 'دانلود در مرورگر');
      link.href = url;
      link.rel = 'noreferrer';
      link.addEventListener('click', event => {
        event.preventDefault();
        telegram.open(url);
      });
      exportStatus.replaceChildren('فایل آماده است. ', link);
      exportStatus.hidden = false;
      try {
        telegram.download(url, filename);
      } catch {
        // The browser link remains available when the native prompt cannot open.
      }
      return;
    }

    const url = URL.createObjectURL(file);
    const download = node('a');
    download.href = url;
    download.download = filename;
    document.body.append(download);
    download.click();
    download.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function runDownload(work) {
    if (downloadTask) return;
    const controller = new AbortController();
    downloadTask = controller;
    exportButton.disabled = true;
    exportStatus.hidden = true;
    exportStatus.replaceChildren();
    try {
      await work(controller.signal);
    } catch (issue) {
      if (!controller.signal.aborted) {
        exportStatus.textContent = issue.message || 'گزارش آماده نشد. دوباره تلاش کنید.';
        exportStatus.hidden = false;
      }
    } finally {
      if (downloadTask === controller) {
        downloadTask = null;
        exportButton.disabled = matches.length === 0;
      }
    }
  }

  exportButton.addEventListener('click', () => runDownload(signal => {
    const created = new Date();
    return downloadReport(matches, 'checkbot-report-' + dayKey.format(created) + '.html',
      'گزارش نتایج جست‌وجوی چک‌بات', 'حواله‌های مطابق فیلتر و همهٔ فیش‌های آن‌ها', signal);
  }));

  for (const input of inputs) input.addEventListener('input', render);
  function clear() {
    for (const input of inputs) {
      if (input.type === 'checkbox') input.checked = false;
      else input.value = '';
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
    applyLiveTransfers(updates) {
      const merged = mergeLiveTransfers(transfers, updates);
      if (merged !== transfers) { transfers = merged; render(); }
    },
    render,
    clear,
    reset() {
      transfers = [];
      loaded = false;
      downloadTask?.abort();
      downloadTask = null;
      exportStatus.hidden = true;
      exportStatus.replaceChildren();
      clear();
    },
  };
}
