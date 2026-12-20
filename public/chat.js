// Keep active conversations responsive while reducing background polling.
export function chatRefreshDelay(inChat, failures = 0) {
  const normal = inChat ? 2000 : 8000;
  return failures ? Math.min(30000, Math.max(8000, normal * 2 ** Math.min(failures, 4))) : normal;
}

const chatDayKey = new Intl.DateTimeFormat('en-CA', { dateStyle: 'short', timeZone: 'Asia/Tehran' });

// Plan only the newly loaded page. The following boundary is removed when
// older messages belong to the same Tehran day as the existing first message.
export function chatDayPlan(messages, previousDay = null, followingDay = null) {
  let day = previousDay;
  const entries = messages.map(message => {
    const nextDay = chatDayKey.format(new Date(message.created));
    const divider = nextDay !== day;
    day = nextDay;
    return { message, day, divider };
  });
  return { entries, joinsFollowingDay: entries.length > 0 && day === followingDay };
}

export function createChat(api, dateDivider) {
  const find = id => document.getElementById(id);
  const dialog = find('chat');
  const launch = find('chat-launch');
  const badge = find('chat-unread');
  const log = find('chat-log');
  const list = find('chat-messages');
  const empty = find('chat-empty');
  const older = find('chat-older');
  const latest = find('chat-new');
  const form = find('chat-form');
  const input = find('chat-text');
  const send = form.querySelector('button');
  const error = find('chat-error');
  const presenceCount = find('chat-online-count');
  const presenceList = find('chat-online-list');
  let presenceKey = null;

  function renderPresence(users) {
    const key = users === null ? 'unavailable' : JSON.stringify(users);
    if (presenceKey === key) return;
    presenceKey = key;
    presenceList.replaceChildren();
    if (users === null) {
      presenceCount.textContent = 'وضعیت آنلاین در دسترس نیست';
      return;
    }
    presenceCount.textContent = number.format(users.length) + ' نفر آنلاین';
    for (const user of users) {
      const item = document.createElement('li');
      item.className = 'chat-online-user';
      const dot = document.createElement('span');
      dot.className = 'chat-online-dot';
      dot.setAttribute('aria-hidden', 'true');
      const name = document.createElement('bdi');
      name.textContent = user.name + (user.id === session?.userId ? ' (شما)' : '');
      item.append(dot, name);
      presenceList.append(item);
    }
  }

  const number = new Intl.NumberFormat('fa-IR');
  const clock = new Intl.DateTimeFormat('fa-IR', { timeStyle: 'short', timeZone: 'Asia/Tehran' });
  const date = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Tehran' });
  let session;
  const viewport = window.visualViewport;
  let timer;

  function atBottom() {
    return log.scrollHeight - log.scrollTop - log.clientHeight < 12;
  }

  function scrollToEnd() {
    log.scrollTop = log.scrollHeight;
  }

  function unread(count) {
    const countText = number.format(count);
    badge.textContent = countText;
    badge.hidden = count === 0;
    launch.setAttribute('aria-label', count ? `گفت‌وگو، ${countText} پیام خوانده‌نشده` : 'گفت‌وگو');
    latest.textContent = countText + ' پیام تازه';
    latest.hidden = !dialog.open || count === 0 || atBottom();
  }

  function messageCard(message, userId) {
    const node = document.createElement('article');
    node.className = 'chat-message' + (message.user_id === userId ? ' chat-own' : '');
    const author = document.createElement('strong');
    author.textContent = message.author;
    const content = document.createElement('p');
    content.dir = 'auto';
    content.textContent = message.message;
    const timestamp = document.createElement('time');
    const created = new Date(message.created);
    timestamp.textContent = clock.format(created);
    timestamp.title = date.format(created);
    timestamp.dateTime = message.created;
    node.append(author, content, timestamp);
    return node;
  }

  function insertMessages(messages, state, prepend = false) {
    if (!messages.length) return;
    const plan = chatDayPlan(messages, prepend ? null : state.newestDay, prepend ? state.oldestDay : null);
    const fragment = document.createDocumentFragment();
    for (const { message, day, divider } of plan.entries) {
      if (divider) {
        const separator = dateDivider(message.created);
        separator.dataset.chatDay = day;
        fragment.append(separator);
      }
      fragment.append(messageCard(message, state.userId));
    }
    const first = plan.entries[0];
    const last = plan.entries.at(-1);
    if (prepend) {
      if (plan.joinsFollowingDay && list.firstElementChild?.dataset.chatDay === last.day) {
        list.firstElementChild.remove();
      }
      list.prepend(fragment);
      state.oldestDay = first.day;
    } else {
      list.append(fragment);
      state.oldestDay ??= first.day;
      state.newestDay = last.day;
    }
  }

  async function markRead() {
    const state = session;
    if (!state || !dialog.open || state.reading || !state.unread || state.newest <= state.readThrough
        || document.visibilityState !== 'visible' || !atBottom()) return;
    const through = state.newest;
    state.reading = true;
    try {
      const result = await api('chat/read', { through });
      if (session !== state) return;
      state.readThrough = through;
      state.unread = result.unread;
      unread(state.unread);
    } catch {
      // The next refresh retries marking visible messages as read.
    } finally {
      state.reading = false;
    }
  }

  async function refresh() {
    const state = session;
    if (!state || document.visibilityState !== 'visible') return;
    if (state.refreshing) {
      state.refreshAgain = true;
      return;
    }
    clearTimeout(timer);
    const inChat = dialog.open;
    state.refreshAgain = false;
    state.refreshing = true;
    const controller = new AbortController();
    const deadline = setTimeout(() => controller.abort(), 12000);
    try {
      if (inChat) {
        const firstPage = !state.loaded;
        const batch = await api(firstPage ? 'chat' : 'chat?after=' + state.newest, undefined, 'GET', controller.signal);
        state.failures = 0;
        if (session !== state || !dialog.open) return;
        const follow = firstPage || atBottom() || state.followSend;
        renderPresence(Array.isArray(batch.online) ? batch.online : null);
        if (batch.messages.length) {
          insertMessages(batch.messages, state);
          state.oldest ||= batch.messages[0].id;
          state.newest = batch.messages.at(-1).id;
        }
        if (firstPage) older.hidden = !batch.more;
        empty.textContent = 'هنوز پیامی در گفتگو نیست.';
        empty.hidden = state.newest !== 0;
        state.loaded = true;
        state.followSend = false;
        if (follow) scrollToEnd();
        state.unread = batch.unread;
        unread(state.unread);
        await markRead();
      } else {
        const result = await api('chat/unread', undefined, 'GET', controller.signal);
        state.failures = 0;
        if (session === state && !dialog.open) {
          state.unread = result.unread;
          unread(state.unread);
        }
      }
    } catch {
      state.failures = (state.failures || 0) + 1;
      if (session === state && dialog.open) renderPresence(null);
      if (session === state && dialog.open && !state.loaded) {
        empty.textContent = 'دریافت پیام‌ها ناموفق بود. دوباره تلاش می‌شود.';
        empty.hidden = false;
      }
    } finally {
      clearTimeout(deadline);
      state.refreshing = false;
      if (session === state && document.visibilityState === 'visible') {
        timer = setTimeout(refresh, state.refreshAgain || inChat !== dialog.open ? 0 : chatRefreshDelay(dialog.open, state.failures));
      }
    }
  }

  older.addEventListener('click', async () => {
    const state = session;
    if (!dialog.open || !state?.oldest) return;
    older.disabled = true;
    try {
      const batch = await api('chat?before=' + state.oldest);
      if (session !== state) return;
      const height = log.scrollHeight;
      const top = log.scrollTop;
      if (batch.messages.length) {
        insertMessages(batch.messages, state, true);
        state.oldest = batch.messages[0].id;
      }
      older.hidden = !batch.more;
      log.scrollTop = top + log.scrollHeight - height;
    } catch (issue) {
      if (session === state) {
        error.textContent = issue.message;
        error.hidden = false;
      }
    } finally {
      if (session === state) older.disabled = false;
    }
  });

  latest.addEventListener('click', () => {
    scrollToEnd();
    markRead();
  });
  log.addEventListener('scroll', () => {
    if (!session || !dialog.open) return;
    unread(session.unread);
    markRead();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') refresh();
    else clearTimeout(timer);
  });

  form.addEventListener('submit', async event => {
    event.preventDefault();
    const state = session;
    const message = input.value.trim();
    if (!state || !dialog.open || !message || send.disabled) return;
    if (state.pending?.message !== message) state.pending = { message, clientId: crypto.randomUUID() };
    send.disabled = true;
    input.readOnly = true;
    error.hidden = true;
    try {
      await api('chat/messages', state.pending);
      if (session !== state) return;
      state.pending = null;
      state.followSend = true;
      form.reset();
      refresh();
    } catch (issue) {
      if (session === state) {
        error.textContent = issue.message;
        error.hidden = false;
      }
    } finally {
      if (session === state) {
        send.disabled = false;
        input.readOnly = false;
        if (dialog.open) input.focus({ preventScroll: true });
      }
    }
  });

  let viewportFrame;
  function fitViewport() {
    if (!dialog.open || !viewport) return;
    const height = Math.round(viewport.height) + 'px';
    const top = Math.round(viewport.offsetTop) + 'px';
    if (dialog.style.getPropertyValue('--chat-visible-height') !== height) dialog.style.setProperty('--chat-visible-height', height);
    if (dialog.style.getPropertyValue('--chat-visible-top') !== top) dialog.style.setProperty('--chat-visible-top', top);
  }

  function scheduleFitViewport() {
    if (viewportFrame !== undefined) return;
    viewportFrame = requestAnimationFrame(() => {
      viewportFrame = undefined;
      fitViewport();
    });
  }

  viewport?.addEventListener('resize', scheduleFitViewport);
  viewport?.addEventListener('scroll', scheduleFitViewport);
  dialog.addEventListener('close', () => {
    if (session && !dialog.open) refresh();
  });

  function stop() {
    clearTimeout(timer);
    session = null;
    if (dialog.open) dialog.close();
    launch.hidden = true;
    find('workspace').classList.remove('has-chat-launch');
    older.hidden = true;
    older.disabled = false;
    empty.hidden = true;
    error.hidden = true;
    list.replaceChildren();
    presenceList.replaceChildren();
    presenceCount.textContent = 'در حال بررسی وضعیت آنلاین…';
    presenceKey = null;
    form.reset();
    send.disabled = false;
    input.readOnly = false;
    unread(0);
  }

  return {
    stop,
    start(user) {
      stop();
      session = { userId: user.id, newest: 0, oldest: 0, readThrough: 0, unread: 0 };
      launch.hidden = false;
      find('workspace').classList.add('has-chat-launch');
      refresh();
    },
    open() {
      if (!session || dialog.open) return;
      if (!session.loaded) {
        empty.textContent = 'در حال دریافت پیام‌ها…';
        empty.hidden = false;
      }
      presenceList.replaceChildren();
      presenceCount.textContent = 'در حال بررسی وضعیت آنلاین…';
      presenceKey = null;
      dialog.showModal();
      fitViewport();
      scrollToEnd();
      unread(session.unread);
      refresh();
    },
  };
}
