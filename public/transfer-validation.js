import { contactKey, normalizeDigits } from './contact-name.js';

// Validate all fields together only at final submission. Match server amount
// precision and contact-name checks, including Persian and Arabic digits.
export function transferValidation(data) {
  const errors = {};
  const raw = String(data.amount ?? '').trim();
  const normalized = normalizeAmount(raw);
  if (!raw) errors.amount = 'مبلغ حواله را وارد کنید.';
  else if (!/^\d{1,18}(?:\.\d{1,9})?$/.test(normalized)) {
    errors.amount = 'مبلغ نامعتبر است؛ فقط عدد و در صورت نیاز نقطه وارد کنید (مثلاً ۱۲۵.۵۰۰).';
  } else if (!/[1-9]/.test(normalized)) errors.amount = 'مبلغ حواله باید بیشتر از صفر باشد.';
  for (const [field, label] of [['sender', 'طرف اول (بستانکار)'], ['recipient', 'طرف دوم (بدهکار)']]) {
    const name = String(data[field] ?? '').trim();
    if (!contactKey(name) || !/[^\s\p{Cf}]/u.test(name)) errors[field] = label + ' را وارد کنید.';
    else if (name.length > 100) errors[field] = label + ' حداکثر ۱۰۰ نویسه است.';
  }
  if (String(data.description ?? '').trim().length > 250) errors.description = 'شرح حواله حداکثر ۲۵۰ نویسه است.';
  return errors;
}

// Accept either ungrouped digits or a correctly grouped whole part, never
// interpret a malformed decimal/comma as a different financial amount.
export function normalizeAmount(value) {
  const raw = normalizeDigits(String(value ?? '').trim()).replace('٫', '.').replaceAll('٬', ',');
  return /^\d{1,3}(?:,\d{3}){1,5}(?:\.\d{1,9})?$/.test(raw) ? raw.replaceAll(',', '') : raw;
}

// Keep the caret tied to typed digits when grouping changes.
export function formatAmountEntry(value, caret = value.length) {
  const count = value.slice(0, caret).replace(/[,٬]/g, '').length;
  const raw = value.replace(/[,٬]/g, '');
  if (!/^[0-9۰-۹٠-٩]{0,18}(?:[.٫][0-9۰-۹٠-٩]{0,9})?$/.test(raw)) return { value, caret };
  // Unicode digits are not regex word characters: group explicitly.
  const [whole, fraction] = raw.split(/[.٫]/);
  const grouped = whole.replace(/([0-9۰-۹٠-٩])(?=(?:[0-9۰-۹٠-٩]{3})+$)/g, '$1,')
    + (fraction === undefined ? '' : (raw.includes('٫') ? '٫' : '.') + fraction);
  let position = 0, seen = 0;
  while (position < grouped.length && seen < count) {
    if (grouped[position] !== ',') seen++;
    position++;
  }
  return { value: grouped, caret: position };
}

// A draft allows a trailing decimal point, but only one separator and the
// server's existing precision. Grouping commas are added by the formatter.
export function isAmountDraft(value) {
  return /^[0-9۰-۹٠-٩]{0,18}(?:[.٫][0-9۰-۹٠-٩]{0,9})?$/.test(String(value).replace(/[,٬]/g, ''));
}

export function isAmountPaste(value) {
  const raw = String(value).trim();
  return /^(?:[0-9۰-۹٠-٩]{1,18}|[0-9۰-۹٠-٩]{1,3}(?:[,٬][0-9۰-۹٠-٩]{3}){1,5})(?:[.٫][0-9۰-۹٠-٩]{0,9})?$/.test(raw);
}
