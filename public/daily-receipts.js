import { contactKey, normalizeDigits } from './contact-name.js';

const dayKey = new Intl.DateTimeFormat('en-CA', { dateStyle: 'short', timeZone: 'Asia/Tehran' });
const number = new Intl.NumberFormat('fa-IR');
const byRegistration = (first, second) => first.created.localeCompare(second.created) || first.id - second.id;

export function dailyReceipts(transfers, field, query, day, { exact = false } = {}) {
  const rows = [];
  let total = 0n;
  for (const transfer of transfers) {
    const name = contactKey(normalizeDigits(transfer[field]));
    if (exact ? name !== query : !name.includes(query)) continue;
    for (const receipt of transfer.receipts) {
      if (dayKey.format(new Date(receipt.created)) !== day) continue;
      rows.push({ transfer, receipt });
      total += BigInt(receipt.amount);
    }
  }
  rows.sort((first, second) => byRegistration(first.receipt, second.receipt));
  return { rows, total, count: rows.length };
}

// Amounts are stored in thousandths of a toman. Do not convert through Number.
export function tomanAmount(value, { localized = true } = {}) {
  const amount = BigInt(value);
  const absolute = amount < 0n ? -amount : amount;
  const whole = absolute / 1000n;
  const fraction = String(absolute % 1000n).padStart(3, '0').replace(/0+$/, '');
  const sign = amount < 0n ? '-' : '';
  if (!localized) return sign + whole + (fraction ? '.' + fraction : '');
  return sign + number.format(whole)
    + (fraction ? '٫' + fraction.replace(/\d/g, digit => number.format(Number(digit))) : '');
}
