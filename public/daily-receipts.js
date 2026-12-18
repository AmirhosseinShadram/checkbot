import { contactKey, normalizeDigits } from './contact-name.js';

const dayKey = new Intl.DateTimeFormat('en-CA', { dateStyle: 'short', timeZone: 'Asia/Tehran' });
const byRegistration = (first, second) => first.created.localeCompare(second.created) || first.id - second.id;

export function dailyReceipts(transfers, field, query, day, { exact = false } = {}) {
  const groups = [];
  let total = 0n;
  let count = 0;
  for (const transfer of transfers) {
    const name = contactKey(normalizeDigits(transfer[field]));
    if (exact ? name !== query : !name.includes(query)) continue;
    const receipts = transfer.receipts.filter(receipt => dayKey.format(new Date(receipt.created)) === day)
      .sort(byRegistration);
    if (!receipts.length) continue;
    const subtotal = receipts.reduce((sum, receipt) => sum + BigInt(receipt.amount), 0n);
    groups.push({ transfer, receipts, subtotal });
    count += receipts.length;
    total += subtotal;
  }
  groups.sort((first, second) => byRegistration(first.receipts[0], second.receipts[0]));
  return { groups, total, count };
}
