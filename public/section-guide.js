// Lightweight, local-only first-run tours. These describe existing controls;
// they never click them, mutate application data or make API requests.
const step = (target, title, body, keyboard = '') => ({ target, title, body, keyboard });
export const sectionGuides = {
  ledger: { label: 'حواله‌ها', path: '/', steps: [
    step('#new-transfer', 'ثبت حواله جدید', 'مبلغ به میلیون تومان، طرف اول (بستانکار) و طرف دوم (بدهکار) را وارد کنید. شرح حواله اختیاری است.', 'در کامپیوتر Ctrl پنجره ثبت را باز می‌کند؛ با ↑ و ↓ بین پیشنهاد نام‌ها حرکت کنید و با Enter انتخاب کنید.'),
    step('#transfers .thread-link, #new-transfer', 'باز کردن حواله', 'روی یک حواله بزنید تا فیش‌ها، مبلغ و وضعیت آن را ببینید.', 'با ↑ و ↓ بین حواله‌ها حرکت کنید و با Enter باز کنید. Delete فقط برای حواله قابل حذف، پنجره تأیید را باز می‌کند.'),
    step('#ledger-filter summary', 'فیلتر وضعیت', 'حواله‌های مانده‌دار، دارای کسری یا اضافه‌واریز، فیش نمیاد و ثبت‌شده را جداگانه فیلتر کنید.'),
    step('.followup-launch', 'نیاز به پیگیری', 'از منوی عملیات هر حواله می‌توانید آن را به فهرست پیگیری اضافه کنید و از این دکمه فهرست را ببینید.'),
  ] },
  detail: { label: 'فیش‌های حواله', path: '/', prerequisite: 'ledger', steps: [
    step('#conversation .receipt-form', 'ثبت فیش', 'مبلغ فیش را به میلیون تومان وارد کنید، در صورت نیاز توضیحات بنویسید و ثبت فیش را بزنید.', 'Ctrl نشانگر را روی مبلغ می‌برد، Tab به توضیحات می‌رود و Enter فیش را ثبت می‌کند.'),
    step('#conversation .receipt-thread .receipt, #back-to-ledger', 'مشاهده و اصلاح فیش‌ها', 'فیش‌های ثبت‌شده زیر حواله نمایش داده می‌شوند. از منوی عملیات فیش‌های مجاز می‌توانید آن‌ها را ویرایش یا پس از تأیید حذف کنید.', 'روی فیش با ↑ و ↓ حرکت کنید؛ Enter ویرایش و Delete پنجره تأیید حذف را باز می‌کند.'),
    step('#receipt-select-mode, #receipt-sort, #back-to-ledger', 'انتخاب و جمع فیش‌ها', 'در صورت وجود فیش‌های قابل انتخاب، چند فیش را تیک بزنید تا مبلغ جمع یا متن فیش‌ها را کپی کنید؛ حذف گروهی هم تأیید می‌خواهد.', 'در حالت انتخاب، با ↑ و ↓ حرکت و با Enter تیک بزنید.'),
    step('#conversation .reaction.fire, #conversation .system-registration', 'تکمیل حواله و ثبت در سیستم', 'آتش روشن یعنی دیگر فیش نمی‌آید. روشن کردن آتش در حواله ناقص یا دارای اضافه‌واریز و برداشتن آتش نیاز به تأیید دارد. دکمه ثبت در سیستم برای علامت‌گذاری ثبت حواله یا فیش‌ها در حسابداری است.'),
  ] },
  daily: { label: 'جمع روز', path: '/reports', steps: [
    step('#daily-search-form input[name="sender"]', 'پیدا کردن حواله‌ها', 'نام یا بخشی از نام طرف اول، شرح حواله یا طرف دوم را بنویسید. انتخاب مخاطب هم در دسترس است.', 'Ctrl+F نشانگر را به جست‌وجو می‌برد؛ با ↑ و ↓ بین پیشنهادها و با Enter انتخاب کنید.'),
    step('#daily-search-form input[name="recipient"]', 'جمع دقیق همان طرف', 'با انتخاب مخاطب، نتیجه دقیق‌تر می‌شود. جمع فیش‌های روز و اضافه‌واریز همان روز در نتیجه نمایش داده می‌شود.'),
    step('#daily-results .daily-copy, #daily-results .daily-receipt-details, #daily-search-form', 'کپی مبلغ و جزئیات', 'از دکمه کپی مبلغ برای جمع و از جزئیات حواله‌ها برای دیدن اصل حواله و فیش‌های مربوط به آن روز استفاده کنید.'),
  ] },
  checklist: { label: 'لیست', path: '/list', steps: [
    step('#daily-checklist-date', 'لیست طرف دوم', 'طرف‌های دوم حواله‌های روز، حتی بدون فیش، هر نام فقط یک بار در لیست می‌آیند. از اینجا تاریخ روز را عوض کنید.'),
    step('#daily-checklist-list .daily-checklist-toggle, #daily-checklist-count', 'تیک ارسال جمع', 'وقتی جمع را برای یک نفر فرستادید، دایره کنار نامش را تیک بزنید. نام کاربر تیک‌زننده ثبت می‌شود.', 'با ↑ و ↓ بین ردیف‌ها حرکت کنید و با Enter روی دایره، آن را تیک بزنید.'),
    step('#daily-checklist-list .daily-checklist-name, #daily-checklist-refresh', 'باز کردن جمع هر نفر', 'با انتخاب نام، جمع و حواله‌های مربوط به آن طرف دوم را ببینید. در صورت نیاز از به‌روزرسانی لیست استفاده کنید.'),
  ] },
  backup: { label: 'جست‌وجو', path: '/backup', steps: [
    step('#backup-date-from', 'فیلتر تاریخ', 'بازه تاریخ ثبت حواله را مشخص کنید؛ خالی گذاشتن تاریخ یعنی بدون محدودیت تاریخ.'),
    step('#backup-filters input[name="sender"]', 'جست‌وجوی مشخصات حواله', 'طرف اول، طرف دوم، شرح یا مبلغ حواله را وارد کنید و در صورت نیاز فقط بلاتکلیف‌ها را انتخاب کنید.', 'Ctrl+F به فیلد جست‌وجو می‌رود؛ ↑ و ↓ برای گزینه‌ها و فیلدها استفاده می‌شوند.'),
    step('#backup-filters input[name="receiptDescription"]', 'جست‌وجوی فیش', 'می‌توانید توضیحات یا مبلغ فیش را هم فیلتر کنید تا حواله‌های مرتبط پیدا شوند.'),
    step('#search-report-download', 'مشاهده و دانلود گزارش', 'روی نتیجه بزنید تا حواله باز شود. پس از پیدا شدن نتایج، دکمه دانلود گزارش فعال است.'),
  ] },
  reports: { label: 'گزارش حواله‌ها', path: '/section-5', steps: [
    step('#report-date-from', 'انتخاب بازه گزارش', 'از تاریخ و تا تاریخ را انتخاب کنید تا گزارش به روزهای موردنظر محدود شود.'),
    step('#report-days .report-day, #report-date-clear, #report-date-from', 'گزارش روزانه', 'روی هر تاریخ بزنید تا حواله‌های همان روز را ببینید و در صورت نیاز جزئیات را باز کنید.', 'با کلیدهای جهت بین روزها و با Enter وارد گزارش روز شوید.'),
  ] },
  'report-day': { label: 'حواله‌های هر روز', path: '/section-5', prerequisite: 'reports', steps: [
    step('#report-day-date', 'حواله‌های تاریخ انتخابی', 'تاریخ و تعداد حواله‌های روز در بالای صفحه نمایش داده می‌شود.'),
    step('#report-day-results .report-transfer-link, #report-day-back', 'مشاهده حواله', 'روی کارت حواله بزنید تا فیش‌های آن را باز کنید. با نوار جزئیات فیش، می‌توانید فیش‌ها را بدون خروج از گزارش ببینید.'),
  ] },
  contacts: { label: 'مخاطبین', path: '/contacts', steps: [
    step('#new-contact', 'افزودن مخاطب', 'نام مخاطب را ثبت کنید. کد حسابداری اختیاری است و در جست‌وجو کمک می‌کند.', 'Ctrl افزودن مخاطب را باز می‌کند؛ Tab به کد حسابداری می‌رود و Enter ذخیره می‌کند.'),
    step('#contact-search', 'جست‌وجوی نام', 'نام مخاطب را بنویسید تا فهرست محدود شود. نام‌های ثبت‌شده در پیشنهادهای ثبت حواله نیز استفاده می‌شوند.', 'Ctrl+F جست‌وجو را فعال می‌کند.'),
    step('#contact-list .contact-row, #contact-search', 'ویرایش و حذف مخاطب', 'از دکمه‌های کنار نام استفاده کنید. حذف مخاطب فقط پس از تأیید انجام می‌شود.', 'با ↑ و ↓ بین مخاطبین بروید، Enter برای ویرایش و Delete برای درخواست حذف.'),
  ] },
  users: { label: 'مدیریت کاربران', path: '/users', roles: ['admin'], steps: [
    step('#new-user', 'افزودن حسابدار', 'نام، نام کاربری و رمز ورود حسابدار را تعیین کنید. هر حسابدار با اطلاعات خودش وارد می‌شود.', 'Ctrl فرم افزودن حسابدار را باز می‌کند.'),
    step('#user-search', 'پیدا کردن حسابدار', 'نام یا نام کاربری را جست‌وجو کنید.', 'Ctrl+F جست‌وجو را فعال می‌کند.'),
    step('#user-list .person-controls, #user-search', 'ویرایش و مدیریت دسترسی', 'می‌توانید مشخصات یا رمز حسابدار را تغییر دهید و پس از تأیید، دسترسی او را قطع کنید. سوابق قبلی او در دفتر می‌ماند.'),
  ] },
  shops: { label: 'مدیریت مغازه‌ها', path: '/shops', roles: ['superadmin'], steps: [
    step('#new-shop', 'افزودن مغازه', 'نام مغازه و اطلاعات اولین ادمین آن را ثبت کنید. اطلاعات مغازه‌ها از هم جدا هستند.', 'Ctrl فرم ایجاد مغازه و ادمین را باز می‌کند.'),
    step('#shop-list .person-controls, #new-shop', 'مدیریت ادمین', 'از دکمه‌های هر مغازه برای افزودن، ویرایش یا حذف دسترسی ادمین آن استفاده کنید. حذف حساب نیاز به تأیید دارد.'),
    step('#shop-list .shop-accountants summary, #new-shop', 'حسابداران مغازه', 'فهرست حسابداران هر مغازه را باز کنید تا حساب‌های همان مغازه را مدیریت کنید.'),
  ] },
  followups: { label: 'نیاز به پیگیری', path: '/follow-ups', steps: [
    step('#followups-list .followup-entry .daily-transfer, #followups-title', 'موارد نیازمند پیگیری', 'حواله‌هایی که برای پیگیری علامت خورده‌اند اینجا نمایش داده می‌شوند. روی حواله بزنید تا جزئیات آن باز شود.'),
    step('#followups-list .followup-entry .settings-actions, #followups-title', 'توضیح و نتیجه پیگیری', 'توضیح یا نتیجه را ثبت کنید، مورد را انجام‌شده علامت بزنید یا آن را از فهرست پیگیری بردارید. برداشتن از لیست، حواله را حذف نمی‌کند.'),
  ] },
  changes: { label: 'آخرین تغییرات', path: '/changes', steps: [
    step('#changes-list .change-card, #changes-title', 'هشدارهای مهم', 'حذف حواله یا فیش، اضافه‌واریز و آتش‌زدن حواله ناقص در این بخش نمایش داده می‌شود.'),
    step('#changes-refresh', 'مشاهده اطلاعات جدید', 'برای دریافت دوباره هشدارها از این دکمه استفاده کنید. اگر حواله هنوز در دسترس باشد، روی هشدار بزنید تا باز شود.'),
  ] },
  settings: { label: 'منو', path: '/settings', steps: [
    step('#shop-settings-actions a[href="/contacts"], #superadmin-settings-actions a[href="/shops"]', 'بخش‌های مدیریتی', 'منو دسترسی‌های متناسب با حساب شما را نمایش می‌دهد؛ گزارش، مخاطبین، مدیریت کاربران یا مدیریت مغازه‌ها.'),
    step('#settings a[href="/settings/appearance"]', 'تنظیمات برنامه', 'تم و اندازه فونت را متناسب با نیاز خود تغییر دهید.'),
    step('#open-guide', 'مشاهده مجدد آموزش', 'هر زمان لازم بود، از این دکمه آموزش هر بخش را دوباره باز کنید.'),
  ] },
  trash: { label: 'سطل زباله', path: '/trash', roles: ['admin'], steps: [
    step('#trash-list .trash-card, #trash-title', 'حذف‌های اخیر', 'حواله‌ها و فیش‌های حذف‌شده تا ۳۰ روز در این بخش قابل بازیابی‌اند؛ نام حذف‌کننده و مهلت بازیابی مشخص است.'),
    step('#trash-list .trash-restore, #trash-refresh', 'بازیابی امن', 'حواله و فیش‌های همراه آن یا فیشی از یک حواله فعال را با تأیید بازیابی کنید. ثبت حسابداری فیش بازیابی‌شده را دوباره بررسی کنید.'),
  ] },
  'appearance-settings': { label: 'تنظیمات ظاهر', path: '/settings/appearance', steps: [
    step('#appearance-settings fieldset.appearance:not(.text-size)', 'تم روز و شب', 'ظاهر روشن یا تیره را انتخاب کنید. انتخاب در همین مرورگر حفظ می‌شود.'),
    step('#appearance-settings fieldset.text-size', 'اندازه فونت', 'فونت را کوچک، متوسط یا بزرگ کنید تا اطلاعات راحت‌تر خوانده شوند.'),
  ] },
  'system-backup': { label: 'بک‌آپ و بازیابی', path: '/settings/system-backup', roles: ['admin','superadmin'], steps: [
    step('#system-backup-export-form input[name="password"]', 'ساخت فایل پشتیبان', 'رمزی حداقل ۱۲ نویسه انتخاب کنید و فایل پشتیبان را ذخیره کنید. رمز را در جای امن نگه دارید؛ برای باز کردن فایل لازم است.'),
    step('#system-backup-restore-form input[name="backup"]', 'بازیابی فایل پشتیبان', 'فایل و رمز آن را وارد کنید. قبل از بازیابی توضیحات همان صفحه را با دقت بخوانید و مطمئن شوید فایل صحیح است.'),
  ] },
  'app-order': { label: 'درباره ما و پشتیبانی', path: '/settings/app-order', steps: [
    step('#app-order .order-company-brand', 'آشنایی با شرکت', 'اطلاعات شرکت نوآوران فناوری پیشگام سپید و لینک آگهی رسمی تأسیس در این بخش قرار دارد.'),
    step('#app-order .order-call', 'ارتباط با پشتیبانی', 'برای دریافت پشتیبانی یا سفارش نرم‌افزار اختصاصی از دکمه تماس استفاده کنید.'),
  ] },
};

const format = new Intl.NumberFormat('fa-IR', { useGrouping: false });
export function guideKey(user, page) {
  return user?.id != null && ['admin', 'accountant', 'superadmin'].includes(user.role) && sectionGuides[page]
    ? 'checkbot:guide:v1:' + user.id + ':' + user.role + ':' + page : null;
}
export function canGuide(user, page, canOpen) {
  const guide = sectionGuides[page];
  return Boolean(guideKey(user, page) && (!guide.roles || guide.roles.includes(user.role)) && canOpen(guide.path));
}
export function createGuideHistory(getStorage) {
  const seen = new Set();
  return {
    has(key) {
      if (!key) return false;
      if (seen.has(key)) return true;
      try { return getStorage().getItem(key) === 'done'; } catch { return false; }
    },
    mark(key) {
      if (!key) return;
      seen.add(key);
      try { getStorage().setItem(key, 'done'); } catch { /* private mode / quota: this session still works */ }
    },
  };
}

// Geometry is calculated relative to the actual modal viewport; clip at the screen
// edges and leave the card opposite the highlight wherever possible.
export function spotlightBox(view, target, margin = 6) {
  if (!target || !view.width || !view.height || target.width <= 0 || target.height <= 0
      || target.right <= view.left || target.left >= view.right || target.bottom <= view.top || target.top >= view.bottom) return null;
  const left = Math.max(0, target.left - view.left - margin);
  const top = Math.max(0, target.top - view.top - margin);
  const right = Math.min(view.width, target.right - view.left + margin);
  const bottom = Math.min(view.height, target.bottom - view.top + margin);
  if (right - left < 8 || bottom - top < 8) return null;
  return { left, top, width: right - left, height: bottom - top };
}
export function guidePlacement(view, box, cardHeight) {
  if (!box) return 'center';
  const above = box.top, below = view.height - box.top - box.height;
  return below >= cardHeight + 20 || below >= above ? 'bottom' : 'top';
}

export function setupSectionGuide({ doc, win, desktop, getContext, canOpen, navigate, busy = () => false }) {
  const el = selector => doc.querySelector(selector);
  const dialog = el('#section-guide');
  const card = el('#guide-card');
  const spotlight = el('#guide-spotlight');
  const title = el('#guide-title');
  const description = el('#guide-description');
  const keyboard = el('#guide-keyboard');
  const section = el('#guide-section');
  const count = el('#guide-count');
  const actions = el('#guide-actions');
  const previous = el('#guide-previous');
  const next = el('#guide-next');
  const options = el('#guide-options');
  const closePicker = el('#guide-close-library');
  const history = createGuideHistory(() => win.localStorage);
  let state = null, pending = null, timer = null, frame = null;

  function allowed(context, page) {
    return context && canGuide(context.user, page, canOpen);
  }
  function sameUser(context, key, page) {
    return context && guideKey(context.user, page) === key;
  }
  function targetFor(run) {
    const selector = sectionGuides[run.page].steps[run.index].target;
    // Prefer an already visible row over scrolling away from the user's location.
    const view = dialog.getBoundingClientRect();
    for (const part of selector.split(',')) {
      let first = null;
      for (const item of doc.querySelectorAll(part.trim())) {
        if (item.closest('[hidden], dialog:not([open])') || !item.getClientRects().length) continue;
        first ??= item;
        const rect = item.getBoundingClientRect();
        if (rect.top >= view.top && rect.bottom <= view.bottom && rect.left >= view.left && rect.right <= view.right) return item;
      }
      if (first) return first;
    }
    return null;
  }
  function updateGeometry() {
    if (!dialog.open || state?.kind !== 'tour') return;
    const view = dialog.getBoundingClientRect();
    if (!state.target?.isConnected) state.target = targetFor(state);
    const box = spotlightBox(view, state.target?.getBoundingClientRect());
    spotlight.hidden = !box;
    dialog.classList.toggle('guide-no-spotlight', !box);
    if (box) {
      for (const [name, value] of Object.entries(box)) spotlight.style[name] = value + 'px';
    }
    dialog.dataset.placement = guidePlacement(view, box, card.getBoundingClientRect().height);
  }
  function queueGeometry() {
    if (frame !== null || !dialog.open || state?.kind !== 'tour') return;
    frame = win.requestAnimationFrame(() => {
      frame = null;
      updateGeometry();
    });
  }
  function listenGeometry() {
    win.addEventListener('resize', queueGeometry);
    win.addEventListener('scroll', queueGeometry, { passive: true });
    win.visualViewport?.addEventListener('resize', queueGeometry);
  }
  function stopGeometry() {
    win.removeEventListener('resize', queueGeometry);
    win.removeEventListener('scroll', queueGeometry);
    win.visualViewport?.removeEventListener('resize', queueGeometry);
    if (frame !== null) win.cancelAnimationFrame(frame);
    frame = null;
  }
  function renderStep() {
    if (state?.kind !== 'tour') return;
    const guide = sectionGuides[state.page];
    const item = guide.steps[state.index];
    section.textContent = guide.label;
    title.textContent = item.title;
    description.textContent = item.body;
    keyboard.textContent = desktop ? item.keyboard.replace(/Ctrl(?:\+F)?|Enter|Delete|Tab|↑ و ↓/g, key => '\u2066' + key + '\u2069') : '';
    keyboard.hidden = !keyboard.textContent;
    count.textContent = 'مرحله ' + format.format(state.index + 1) + ' از ' + format.format(guide.steps.length);
    previous.disabled = state.index === 0;
    next.textContent = state.index === guide.steps.length - 1 ? 'پایان آموزش' : 'بعدی';
    const target = state.target = targetFor(state);
    if (target) {
      const view = dialog.getBoundingClientRect(), rect = target.getBoundingClientRect();
      if (rect.top < view.top || rect.bottom > view.bottom || rect.left < view.left || rect.right > view.right) {
        target.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'auto' });
      }
    }
    card.scrollTop = 0;
    updateGeometry();
    queueGeometry();
    // Keep focus on the primary step action, not the application behind the modal.
    next.focus({ preventScroll: true });
  }
  function abandon() {
    state = null;
    stopGeometry();
    if (dialog.open) dialog.close();
  }
  function finish() {
    const run = state;
    if (!run) return;
    if (run.kind === 'tour') history.mark(run.key);
    abandon();
    const context = getContext();
    if (run.kind === 'tour' && sameUser(context, run.key, run.page) && context.page === run.page) {
      win.scrollTo(run.x, run.y);
      if (run.focus?.isConnected && !run.focus.closest('[hidden]')) run.focus.focus({ preventScroll: true });
    }
  }
  function start(context, force = false) {
    if (!allowed(context, context.page) || dialog.open || doc.querySelector('dialog[open]') || busy()) return false;
    const key = guideKey(context.user, context.page);
    if (!force && history.has(key)) return false;
    state = { kind: 'tour', page: context.page, key, index: 0, focus: doc.activeElement, x: win.scrollX, y: win.scrollY };
    actions.hidden = false;
    options.hidden = true;
    closePicker.hidden = true;
    section.hidden = false;
    count.hidden = false;
    spotlight.hidden = true;
    dialog.classList.add('guide-no-spotlight');
    dialog.dataset.placement = 'center';
    try {
      dialog.showModal();
    } catch {
      abandon();
      return false;
    }
    listenGeometry();
    renderStep();
    return true;
  }
  function schedule() {
    if (timer !== null) win.clearTimeout(timer);
    timer = win.setTimeout(() => {
      timer = null;
      const context = getContext();
      if (!context) return;
      if (pending && !sameUser(context, pending.key, pending.page)) pending = null;
      const replay = pending?.page === context.page;
      if (pending && !replay) {
        // Context-dependent lessons wait until a transfer/day is actually opened.
        if (sectionGuides[pending.page].prerequisite === context.page) return;
        pending = null;
      }
      if (busy() || doc.querySelector('dialog[open]')) return;
      // Do not interrupt a user who has already started typing in this section.
      const active = doc.activeElement;
      if (!replay && active?.matches('input, textarea, [contenteditable]') && active.value?.trim()) return;
      if (start(context, replay) && replay) pending = null;
    }, 180);
  }
  function choose(page) {
    const context = getContext();
    if (state?.kind !== 'picker' || !allowed(context, page)) return;
    pending = { page, key: guideKey(context.user, page) };
    abandon();
    if (context.page === page || context.page === sectionGuides[page].prerequisite) {
      if (context.page === page) schedule();
      else navigate(sectionGuides[page], { alreadyThere: true });
    } else navigate(sectionGuides[page], { alreadyThere: false });
  }
  function openLibrary() {
    const context = getContext();
    if (!context || busy() || doc.querySelector('dialog[open]')) return;
    if (timer !== null) { win.clearTimeout(timer); timer = null; }
    pending = null;
    state = { kind: 'picker' };
    spotlight.hidden = true;
    section.hidden = true;
    count.hidden = true;
    keyboard.hidden = true;
    actions.hidden = true;
    closePicker.hidden = false;
    options.hidden = false;
    title.textContent = 'راهنمای استفاده';
    description.textContent = 'بخشی را انتخاب کنید تا آموزش آن را دوباره ببینید.';
    options.replaceChildren(...Object.entries(sectionGuides).filter(([page]) => allowed(context, page)).map(([page, guide]) => {
      const button = doc.createElement('button');
      button.type = 'button';
      button.className = 'outline guide-option';
      button.textContent = guide.label;
      if (guide.prerequisite) {
        const hint = doc.createElement('small');
        hint.textContent = page === 'detail' ? 'بعد از باز کردن یک حواله' : 'بعد از انتخاب یک روز';
        button.append(hint);
      }
      button.addEventListener('click', () => choose(page));
      return button;
    }));
    dialog.classList.add('guide-no-spotlight');
    dialog.dataset.placement = 'center';
    try { dialog.showModal(); } catch { abandon(); return; }
    options.querySelector('button')?.focus({ preventScroll: true });
  }

  previous.addEventListener('click', () => {
    if (state?.kind !== 'tour' || state.index === 0) return;
    state.index--;
    renderStep();
  });
  next.addEventListener('click', () => {
    if (state?.kind !== 'tour') return;
    if (state.index === sectionGuides[state.page].steps.length - 1) return finish();
    state.index++;
    renderStep();
  });
  el('#guide-skip').addEventListener('click', finish);
  closePicker.addEventListener('click', abandon);
  el('#open-guide').addEventListener('click', openLibrary);
  dialog.addEventListener('cancel', event => { event.preventDefault(); finish(); });
  dialog.addEventListener('close', () => {
    // Navigation, logout or session expiry may close this dialog externally.
    // Such an interruption must not mark an unfinished lesson as completed.
    if (!dialog.open) { state = null; stopGeometry(); }
  });
  return {
    schedule,
    reset() {
      if (timer !== null) win.clearTimeout(timer);
      timer = null; pending = null;
      abandon();
    },
  };
}
