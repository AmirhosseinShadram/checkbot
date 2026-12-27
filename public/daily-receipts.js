import { contactKey, normalizeDigits, wordPrefixMatch } from './contact-name.js';

const dayKey = new Intl.DateTimeFormat('en-CA', { dateStyle: 'short', timeZone: 'Asia/Tehran' });
const number = new Intl.NumberFormat('fa-IR');
const ungroupedNumber = new Intl.NumberFormat('fa-IR', { useGrouping: false });
const byRegistration = (first, second) => first.created.localeCompare(second.created) || first.id - second.id;

const normalizedName = name => contactKey(normalizeDigits(name ?? ''));

// All filled fields constrain the same transfer. Group by the full names of
// those fields, never by the typed fragments, so similar names stay separate.
export function dailyReceipts(transfers, filters, day) {
  if (!filters.length) return [];
  const groups = new Map();
  for (const transfer of transfers) {
    const names = Object.fromEntries(filters.map(({ field }) => [field, transfer[field] ?? '']));
    const keys = filters.map(({ field }) => normalizedName(names[field]));
    if (!filters.every(({ query, exact }, index) => exact ? keys[index] === query : wordPrefixMatch(keys[index], query))) continue;
    const key = JSON.stringify(keys);
    let group = groups.get(key);
    // Attribute excess to the receipt that crosses the transfer amount,
    // accounting for earlier days without including their excess in today.
    let remaining = BigInt(transfer.amount);
    for (const receipt of transfer.receipts.toSorted(byRegistration)) {
      const receiptDay = dayKey.format(new Date(receipt.created));
      if (receiptDay > day) break;
      const amount = BigInt(receipt.amount);
      const covered = amount < remaining ? amount : remaining;
      const excess = amount - covered;
      remaining -= covered;
      if (receiptDay !== day) continue;
      if (!group) {
        group = { names, rows: [], total: 0n, excess: 0n, count: 0 };
        groups.set(key, group);
      }
      group.rows.push({ transfer, receipt, excess });
      group.total += amount;
      group.excess += excess;
      group.count++;
    }
  }
  for (const group of groups.values()) {
    group.rows.sort((first, second) => byRegistration(first.receipt, second.receipt));
  }
  return [...groups.values()].sort((first, second) =>
    filters.reduce((order, { field }) => order || first.names[field].localeCompare(second.names[field], 'fa-IR'), 0));
}

// Amounts are stored in thousandths of a toman. Do not convert through Number.
export function tomanAmount(value, { localized = true, grouped = true } = {}) {
  const amount = BigInt(value);
  const absolute = amount < 0n ? -amount : amount;
  const whole = absolute / 1000n;
  const fraction = String(absolute % 1000n).padStart(3, '0').replace(/0+$/, '');
  const sign = amount < 0n ? '-' : '';
  if (!localized) return sign + whole + (fraction ? '.' + fraction : '');
  return sign + (grouped ? number : ungroupedNumber).format(whole)
    + (fraction ? '٫' + fraction.replace(/\d/g, digit => number.format(Number(digit))) : '');
}

// Clipboard uses millions of tomans (stored as billionths), without rounding.
export function millionTomanAmount(value) {
  const amount = BigInt(value);
  const absolute = amount < 0n ? -amount : amount;
  const unit = 1000000000n;
  const fraction = String(absolute % unit).padStart(9, '0').replace(/0+$/, '');
  return (amount < 0n ? '-' : '') + absolute / unit + (fraction ? '.' + fraction : '');
}

export function dailyReceiptExpression(rows, total) {
  return rows.map(({ receipt }) => millionTomanAmount(receipt.amount)).join(' + ') + ' = ' + millionTomanAmount(total);
}
