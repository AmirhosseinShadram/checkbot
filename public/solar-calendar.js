const dayMs = 86400000;
const monthNames = ['فروردین', 'اردیبهشت', 'خرداد', 'تیر', 'مرداد', 'شهریور', 'مهر', 'آبان', 'آذر', 'دی', 'بهمن', 'اسفند'];
const calendar = new Intl.DateTimeFormat('en-US-u-ca-persian-nu-latn', {
  year: 'numeric', month: 'numeric', day: 'numeric', timeZone: 'UTC',
});
const number = new Intl.NumberFormat('fa-IR', { useGrouping: false });

function solarParts(utcDay) {
  const parts = {};
  for (const { type, value } of calendar.formatToParts(utcDay * dayMs)) {
    if (type === 'year' || type === 'month' || type === 'day') parts[type] = Number(value);
  }
  return parts;
}

function monthStart(year, month) {
  const target = year * 12 + month;
  // Search around the corresponding Gregorian year using actual calendar boundaries.
  let lower = Date.UTC(year + 620, 0, 1) / dayMs;
  let upper = Date.UTC(year + 623, 0, 1) / dayMs;
  while (lower < upper) {
    const middle = Math.floor((lower + upper) / 2);
    const parts = solarParts(middle);
    if (parts.year * 12 + parts.month < target) lower = middle + 1;
    else upper = middle;
  }
  return lower;
}

export function setupSolarCalendar({ todayKey, formatDay, onChange }) {
  const dialog = document.querySelector('#report-calendar');
  const grid = document.querySelector('#report-calendar-days');
  const monthSelect = document.querySelector('#report-calendar-month');
  const yearSelect = document.querySelector('#report-calendar-year');
  const fields = [...document.querySelectorAll('[data-calendar-bound]')];
  let field;
  let today;
  let year;
  let month;

  monthSelect.replaceChildren(...monthNames.map((name, index) => new Option(name, index + 1)));

  function setField(button, key) {
    button.dataset.day = key;
    button.querySelector('bdi').textContent = key ? formatDay(new Date(key)) : 'انتخاب تاریخ';
  }

  function select(key) {
    setField(field, key);
    dialog.close();
    field.focus();
    onChange(field);
  }

  function render() {
    monthSelect.value = month;
    if (![...yearSelect.options].some(option => Number(option.value) === year)) {
      const first = Math.min(year, solarParts(Date.parse(today) / dayMs).year) - 10;
      yearSelect.replaceChildren(...Array.from({ length: 21 }, (_, index) => {
        const option = first + index;
        return new Option(number.format(option), option);
      }));
      if (year > first + 20) yearSelect.add(new Option(number.format(year), year));
    }
    yearSelect.value = year;
    const start = monthStart(year, month);
    const end = monthStart(year, month + 1);
    const weekday = (new Date(start * dayMs).getUTCDay() + 1) % 7;
    const fragment = document.createDocumentFragment();
    for (let index = 0; index < weekday; index++) fragment.append(document.createElement('span'));
    for (let utcDay = start; utcDay < end; utcDay++) {
      const date = new Date(utcDay * dayMs);
      const key = date.toISOString().slice(0, 10);
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = number.format(utcDay - start + 1);
      button.dataset.day = key;
      button.setAttribute('aria-label', formatDay(date));
      button.setAttribute('aria-pressed', String(field.dataset.day === key));
      if (key === today) button.setAttribute('aria-current', 'date');
      button.addEventListener('click', () => select(key));
      fragment.append(button);
    }
    grid.replaceChildren(fragment);
  }

  function shiftMonth(offset) {
    if (month + offset === 0) {
      year--;
      month = 12;
    } else if (month + offset === 13) {
      year++;
      month = 1;
    } else {
      month += offset;
    }
    render();
  }

  for (const button of fields) {
    button.addEventListener('click', () => {
      field = button;
      today = todayKey();
      ({ year, month } = solarParts(Date.parse(button.dataset.day || today) / dayMs));
      document.querySelector('#report-calendar-title').textContent = 'انتخاب ' + button.dataset.calendarBound;
      render();
      dialog.showModal();
      (grid.querySelector('[aria-pressed="true"], [aria-current="date"]') || grid.querySelector('button')).focus();
    });
  }
  document.querySelector('#report-calendar-prev').addEventListener('click', () => shiftMonth(-1));
  document.querySelector('#report-calendar-next').addEventListener('click', () => shiftMonth(1));
  monthSelect.addEventListener('change', () => { month = Number(monthSelect.value); render(); });
  yearSelect.addEventListener('change', () => { year = Number(yearSelect.value); render(); });
  document.querySelector('#report-calendar-today').addEventListener('click', () => select(todayKey()));
  document.querySelector('#report-calendar-remove').addEventListener('click', () => select(''));
  return {
    clear(container) {
      for (const button of fields) {
        if (container.contains(button)) setField(button, '');
      }
    },
  };
}
