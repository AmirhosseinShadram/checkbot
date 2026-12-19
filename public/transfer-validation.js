import { contactKey, normalizeDigits } from './contact-name.js';

// Validate all fields together only at final submission. Match server amount
// precision and contact-name checks, including Persian and Arabic digits.
export function transferValidation(data) {
  const errors = {};
  const raw = String(data.amount ?? '').trim();
  const normalized = normalizeDigits(raw).replace('٫', '.');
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
