import { contactKey, normalizeDigits as digits } from './contact-name.js';

const scale = 1000000000n;

function searchAmount(value) {
  const normalized = digits(value).replace(/[,٬\s]/g, '').replace('٫', '.');
  if (!/^\d{1,18}(?:\.\d{1,9})?$/.test(normalized)) return null;
  const [whole, fraction = ''] = normalized.split('.');
  return BigInt(whole) * scale + BigInt(fraction.padEnd(9, '0'));
}

const textMatch = (value, term) => contactKey(digits(value || '')).includes(term);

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
.receipt-code{color:#344e60}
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

function exportRecord(record) {
  return { id: record.id, key: record.backup_key, amount: record.amount, created: record.created, author: record.author };
}

function exportTransfer(transfer) {
  return {
    ...exportRecord(transfer),
    sender: transfer.sender,
    recipient: transfer.recipient,
    description: transfer.description,
    baabroo: Number(transfer.baabroo),
    heartClosed: Number(transfer.heart_closed),
    receipts: transfer.receipts.map(receipt => ({
      ...exportRecord(receipt), note: receipt.note, trackingCode: receipt.tracking_code,
    })),
  };
}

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

function telegramDownloadBridge() {
  const webApp = window.Telegram?.WebApp;
  if (webApp?.initData && typeof webApp.openLink === 'function') {
    return {
      open: url => webApp.openLink(url),
      download: (url, filename) => {
        if (typeof webApp.downloadFile === 'function' && webApp.isVersionAtLeast('8.0')) {
          webApp.downloadFile({ url, file_name: filename });
        }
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
      }
    },
  };
}

export function createBackup({
  readTransfers, contactNameByCode, restore, transferPreview, node, money, number, dayKey, solarDate, time, weekday,
}) {
  const page = document.querySelector('#backup');
  const inputs = [...page.querySelectorAll('#backup-filters input')];
  const from = page.querySelector('#backup-date-from');
  const to = page.querySelector('#backup-date-to');
  const list = page.querySelector('#backup-results');
  const status = page.querySelector('#backup-status');
  const exportButton = page.querySelector('#backup-export');
  const todayButton = page.querySelector('#backup-export-today');
  const todayStatus = page.querySelector('#backup-today-status');
  const clearButton = page.querySelector('#backup-clear');
  const importDialog = document.querySelector('#backup-import-dialog');
  const importForm = document.querySelector('#backup-import-form');
  const importFile = document.querySelector('#backup-import-file');
  const importPreview = document.querySelector('#backup-import-preview');
  const importError = document.querySelector('#backup-import-error');
  const importSubmit = document.querySelector('#backup-import-submit');
  const importResult = document.querySelector('#backup-import-result');
  let transfers = [];
  let matches = [];
  let loaded = false;
  let pendingImport = null;
  let embeddedFonts;
  let downloadTask;
  let renderedQuery;

  function field(label, value, highlighted) {
    const row = node('div');
    const content = node('dd');
    content.append(highlighted ? node('mark', value, 'transfer-search-match') : value || '—');
    row.append(node('dt', label), content);
    return row;
  }

  function fields(...items) {
    const list = node('dl', undefined, 'backup-fields');
    list.append(...items.map(item => field(...item)));
    return list;
  }

  function resultDate(created) {
    const date = new Date(created);
    return weekday.format(date) + ' ' + solarDate.format(date);
  }

  function formatResultDate(created) {
    return resultDate(created) + ' · ' + time.format(new Date(created));
  }

  function receiptCards(transfer, matchedReceipts, highlighted) {
    return transfer.receipts.map(receipt => {
      const entry = node('article', undefined, 'backup-receipt');
      entry.append(node('strong', 'فیش ' + number.format(receipt.id)));
      const matched = matchedReceipts?.has(receipt.id);
      if (matched) {
        entry.classList.add('backup-receipt-match');
        entry.append(node('span', 'منطبق با جست‌وجو', 'backup-match-label'));
      }
      entry.append(fields(
        ['مبلغ فیش', money(receipt.amount), matched && highlighted.receiptAmount],
        ['کد پیگیری', receipt.tracking_code, matched && highlighted.tracking],
        ['ثبت‌کنندهٔ فیش', receipt.author], ['زمان ثبت فیش', formatResultDate(receipt.created)],
        ...(receipt.note ? [['توضیح فیش', receipt.note]] : []),
      ));
      return entry;
    });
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
    const open = node('a', 'باز کردن حواله', 'outline backup-open-transfer');
    open.id = 'backup-transfer-' + transfer.id;
    open.dataset.resultTransfer = transfer.id;
    open.href = '/?transfer=' + transfer.id;
    section.append(preview, open);

    if (transfer.receipts.length) {
      const details = node('details', undefined, 'backup-result-receipts');
      details.dataset.transferId = transfer.id;
      details.open = priorReceiptState.get(String(transfer.id)) ?? Boolean(matchedReceipts?.size);
      const summary = node('summary', number.format(transfer.receipts.length) + ' فیش');
      if (matchedReceipts?.size) {
        summary.append(node('span', number.format(matchedReceipts.size) + ' فیش منطبق', 'backup-match-label'));
      }
      const receipts = node('div', undefined, 'backup-receipts');
      receipts.append(...receiptCards(transfer, matchedReceipts, highlighted));
      details.append(summary, receipts);
      section.append(details);
    } else {
      section.append(node('p', 'فیشی ثبت نشده است.', 'backup-muted backup-no-receipts'));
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
    matches = [];
    list.replaceChildren();
    exportButton.disabled = true;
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
    exportButton.disabled = Boolean(downloadTask) || matches.length === 0;
    status.textContent = matches.length ? `${number.format(matches.length)} حواله` : 'حواله‌ای مطابق فیلترها پیدا نشد.';
  }

  function recordTime(record, includeDate = false) {
    const display = includeDate ? formatResultDate(record.created) : time.format(new Date(record.created));
    const stamp = node('time', display);
    stamp.dateTime = record.created;
    const metadata = node('p', undefined, 'record-meta');
    metadata.append(stamp);
    if (record.author) metadata.append(' · ', node('bdi', record.author));
    return metadata;
  }

  function exportCard({ transfer, matchedReceipts }) {
    const card = node('article', undefined, 'transfer-card');
    const body = node('div', undefined, 'transfer-body');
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
        const tracking = node('span', 'کد پیگیری ', 'receipt-code');
        const code = node('bdi', receipt.tracking_code || 'ثبت نشده');
        if (receipt.tracking_code) code.dir = 'ltr';
        tracking.append(code);
        main.append(receiptAmount, tracking);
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

  async function downloadBackup(matches, filename, title, scope, signal) {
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
    const records = JSON.stringify({ version: 1, transfers: matches.map(match => exportTransfer(match.transfer)) })
      .replace(/</g, '\\u003c');
    embeddedFonts ??= offlineFonts().catch(() => {
      embeddedFonts = undefined;
      return '';
    });
    const fonts = await embeddedFonts;
    const html = `<!doctype html><html lang="fa" dir="rtl"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>بک‌آپ چک‌بات</title>
<style>${fonts}\n${offlineStyle}</style></head><body>${contents.outerHTML}<script type="application/json" id="checkbot-backup-data">${records}</script></body></html>`;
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
        throw new Error(result?.error || 'لینک دانلود بک‌آپ آماده نشد. دوباره تلاش کنید.');
      }
      const url = new URL(result.path, location.origin).href;
      const link = node('a', 'دانلود در مرورگر');
      link.href = url;
      link.rel = 'noreferrer';
      link.addEventListener('click', event => {
        event.preventDefault();
        telegram.open(url);
      });
      todayStatus.replaceChildren('فایل آماده است. ', link);
      todayStatus.hidden = false;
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
    todayButton.disabled = true;
    todayStatus.hidden = true;
    todayStatus.replaceChildren();
    try {
      await work(controller.signal);
    } catch (issue) {
      if (!controller.signal.aborted) {
        todayStatus.textContent = issue.message || 'بک‌آپ آماده نشد. دوباره تلاش کنید.';
        todayStatus.hidden = false;
      }
    } finally {
      if (downloadTask === controller) {
        downloadTask = null;
        todayButton.disabled = false;
        exportButton.disabled = matches.length === 0;
      }
    }
  }

  exportButton.addEventListener('click', () => runDownload(signal => {
    const created = new Date();
    return downloadBackup(matches, 'checkbot-backup-' + dayKey.format(created) + '.html',
      'بک‌آپ حواله‌های چک‌بات', 'حواله‌های مطابق فیلتر و همهٔ فیش‌های آن‌ها', signal);
  }));
  todayButton.addEventListener('click', () => runDownload(async signal => {
    const latest = await readTransfers(signal);
    const created = new Date();
    const today = dayKey.format(created);
    const todayMatches = latest.filter(transfer => dayKey.format(new Date(transfer.created)) === today)
      .map(transfer => ({ transfer }));
    if (todayMatches.length) {
      await downloadBackup(todayMatches, 'checkbot-backup-today-' + today + '.html',
        'بک‌آپ امروز چک‌بات', 'حواله‌های ثبت‌شدهٔ امروز و همهٔ فیش‌های آن‌ها', signal);
    } else {
      todayStatus.textContent = 'امروز حواله‌ای برای بک‌آپ ثبت نشده است.';
      todayStatus.hidden = false;
    }
  }));

  page.querySelector('#backup-import').addEventListener('click', () => {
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
      downloadTask?.abort();
      downloadTask = null;
      todayButton.disabled = false;
      todayStatus.hidden = true;
      todayStatus.replaceChildren();
      clear();
    },
  };
}
