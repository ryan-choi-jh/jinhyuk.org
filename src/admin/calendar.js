// The calendar in DateRange.astro. Pick a first day, then a last one. The two
// date fields under it hold the answer, so typing there works as well.
// Dates are YYYY-MM-DD strings and all sums are in UTC, so no time zone can
// move one.
(function () {
  var details = document.querySelector('.dates');
  if (!details) return;
  var calendar = details.querySelector('[data-calendar]');
  var status = details.querySelector('[data-status]');
  var fromField = details.querySelector('[name=from]');
  var toField = details.querySelector('[name=to]');
  var min = fromField.min;
  var max = fromField.max;

  var from = fromField.value;
  var to = toField.value;
  var pointed = null; // where the range would end if pressed now
  var focused = to;
  var shown = ''; // the later of the two months, as its first day

  function parse(date) {
    return new Date(date + 'T00:00:00Z');
  }
  function text(date, options) {
    options.timeZone = 'UTC';
    return parse(date).toLocaleDateString('en-US', options);
  }
  function addDays(date, days) {
    return new Date(parse(date).getTime() + days * 86400000).toISOString().slice(0, 10);
  }
  function monthOf(date, move) {
    var day = parse(date);
    return new Date(Date.UTC(day.getUTCFullYear(), day.getUTCMonth() + (move || 0), 1)).toISOString().slice(0, 10);
  }
  function clamp(date) {
    return date < min ? min : date > max ? max : date;
  }
  function make(tag, className, content) {
    var element = document.createElement(tag);
    element.className = className;
    if (content) element.textContent = content;
    return element;
  }
  function long(date) {
    return text(date, { month: 'short', day: 'numeric', year: 'numeric' });
  }

  function arrow(label, sign, move, off) {
    var button = make('button', 'dates-arrow', sign);
    button.type = 'button';
    button.disabled = off;
    button.dataset.move = move;
    button.setAttribute('aria-label', label);
    return button;
  }

  function month(first, isEarlier) {
    var box = make('div', 'dates-month' + (isEarlier ? ' dates-earlier' : ''));
    box.setAttribute('role', 'group');
    box.setAttribute('aria-label', text(first, { month: 'long', year: 'numeric' }));
    box.append(make('p', 'dates-name', text(first, { month: 'long', year: 'numeric' })));
    var grid = make('div', 'dates-grid');
    ['M', 'T', 'W', 'T', 'F', 'S', 'S'].forEach(function (name) {
      var head = make('span', 'dates-weekday', name);
      head.setAttribute('aria-hidden', 'true');
      grid.append(head);
    });
    var next = monthOf(first, 1);
    for (var date = first; date < next; date = addDays(date, 1)) {
      var button = make('button', 'dates-day', String(Number(date.slice(8))));
      button.type = 'button';
      button.dataset.date = date;
      button.disabled = date < min || date > max;
      button.setAttribute('aria-label', text(date, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }));
      // Monday is the first column.
      if (date === first) button.style.gridColumnStart = ((parse(date).getUTCDay() + 6) % 7) + 1;
      grid.append(button);
    }
    box.append(grid);
    return box;
  }

  /** Colours the days. Cheap, so it can follow the pointer. */
  function paint() {
    var end = to || pointed || from;
    var low = from < end ? from : end;
    var high = from < end ? end : from;
    calendar.querySelectorAll('.dates-day').forEach(function (button) {
      var date = button.dataset.date;
      var isEnd = date === low || date === high;
      button.classList.toggle('dates-end', isEnd);
      button.classList.toggle('dates-first', date === low && low !== high);
      button.classList.toggle('dates-last', date === high && low !== high);
      button.classList.toggle('dates-inside', date > low && date < high);
      button.setAttribute('aria-pressed', String(date === from || date === to));
      button.tabIndex = date === focused ? 0 : -1;
    });
    var days = Math.round((parse(high) - parse(low)) / 86400000) + 1;
    status.textContent = to
      ? long(low) + ' – ' + long(high) + ', ' + days + (days === 1 ? ' day' : ' days')
      : 'From ' + long(from) + '. Now choose the last day.';
  }

  /** The button for a day, unless it is off screen. A phone shows one month, a wider screen two. */
  function visible(date) {
    var button = calendar.querySelector('.dates-day[data-date="' + date + '"]');
    return button && button.offsetParent !== null ? button : null;
  }

  function draw() {
    calendar.replaceChildren(
      arrow('Earlier month', '‹', -1, shown <= monthOf(min)),
      month(monthOf(shown, -1), true),
      month(shown, false),
      arrow('Later month', '›', 1, shown >= monthOf(max)),
    );
    // One day can always be reached with Tab.
    if (!visible(focused)) focused = clamp(shown);
    paint();
  }

  function pick(date) {
    if (to) {
      from = date;
      to = '';
    } else {
      to = date < from ? from : date;
      from = date < from ? date : from;
    }
    pointed = null;
    focused = date;
    fromField.value = from;
    toField.value = to;
    paint();
  }

  function focus(date) {
    focused = clamp(date);
    if (!visible(focused)) {
      shown = monthOf(focused);
      draw();
    }
    paint();
    visible(focused).focus();
  }

  calendar.addEventListener('click', function (event) {
    var button = event.target.closest('button');
    if (!button) return;
    if (button.dataset.date) {
      pick(button.dataset.date);
      return;
    }
    var move = button.dataset.move;
    shown = monthOf(shown, Number(move));
    draw();
    // Drawing replaced the button, so put the keyboard back on it.
    var again = calendar.querySelector('[data-move="' + move + '"]');
    // At the end it is switched off and cannot take it, so the other one does.
    if (again.disabled) again = calendar.querySelector('.dates-arrow:not(:disabled)');
    if (again) again.focus();
  });
  calendar.addEventListener('pointerover', function (event) {
    if (to || event.pointerType === 'touch') return;
    var button = event.target.closest('.dates-day');
    if (!button || button.disabled) return;
    pointed = button.dataset.date;
    paint();
  });
  calendar.addEventListener('keydown', function (event) {
    var date = event.target.dataset.date;
    if (!date) return;
    var column = (parse(date).getUTCDay() + 6) % 7;
    var moves = {
      ArrowLeft: -1,
      ArrowRight: 1,
      ArrowUp: -7,
      ArrowDown: 7,
      Home: -column,
      End: 6 - column,
    };
    var target;
    if (event.key in moves) target = addDays(date, moves[event.key]);
    else if (event.key === 'PageUp' || event.key === 'PageDown') {
      var first = monthOf(date, event.key === 'PageUp' ? -1 : 1);
      var last = addDays(monthOf(first, 1), -1);
      target = first.slice(0, 8) + date.slice(8);
      if (target > last) target = last;
    } else return;
    event.preventDefault();
    if (!to) pointed = clamp(target);
    focus(target);
  });

  [fromField, toField].forEach(function (field) {
    field.addEventListener('change', function () {
      if (!fromField.value || !toField.value || !field.checkValidity()) return;
      from = fromField.value;
      to = toField.value;
      focused = field.value;
      shown = monthOf(focused);
      draw();
    });
  });

  function close() {
    details.open = false;
  }
  details.addEventListener('toggle', function () {
    if (!details.open) return;
    from = fromField.value = fromField.defaultValue;
    to = toField.value = toField.defaultValue;
    focused = to;
    shown = monthOf(to);
    draw();
  });
  document.addEventListener('keydown', function (event) {
    if (event.key !== 'Escape' || !details.open) return;
    close();
    details.querySelector('summary').focus();
  });
  document.addEventListener('pointerdown', function (event) {
    if (details.open && !details.contains(event.target)) close();
  });
})();
