export function createChat(api) {
  const find = id => document.getElementById(id);
  const page = find('chat');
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
  const number = new Intl.NumberFormat('fa-IR');
  const clock = new Intl.DateTimeFormat('fa-IR', { timeStyle: 'short', timeZone: 'Asia/Tehran' });
  const date = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Tehran' });
  let session;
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
    latest.hidden = count === 0 || atBottom();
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

  async function markRead() {
    const state = session;
    if (!state?.inChat || state.reading || !state.unread || state.newest <= state.readThrough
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
    if (!state || state.refreshing) return;
    clearTimeout(timer);
    state.refreshing = true;
    try {
      if (state.inChat) {
        const firstPage = !state.loaded;
        const batch = await api(firstPage ? 'chat' : 'chat?after=' + state.newest);
        if (session !== state) return;
        const follow = firstPage || atBottom() || state.followSend;
        if (batch.messages.length) {
          list.append(...batch.messages.map(message => messageCard(message, state.userId)));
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
        const result = await api('chat/unread');
        if (session === state) unread(result.unread);
      }
    } catch {
      if (session === state && state.inChat && !state.loaded) {
        empty.textContent = 'دریافت پیام‌ها ناموفق بود. دوباره تلاش می‌شود.';
        empty.hidden = false;
      }
    } finally {
      state.refreshing = false;
      if (session === state) timer = setTimeout(refresh, 2000);
    }
  }

  older.addEventListener('click', async () => {
    const state = session;
    if (!state?.oldest) return;
    older.disabled = true;
    try {
      const batch = await api('chat?before=' + state.oldest);
      if (session !== state) return;
      const height = log.scrollHeight;
      const top = log.scrollTop;
      if (batch.messages.length) {
        list.prepend(...batch.messages.map(message => messageCard(message, state.userId)));
        state.oldest = batch.messages[0].id;
      }
      older.hidden = !batch.more;
      log.scrollTop = top + log.scrollHeight - height;
    } catch (issue) {
      error.textContent = issue.message;
      error.hidden = false;
    } finally {
      older.disabled = false;
    }
  });

  latest.addEventListener('click', () => {
    scrollToEnd();
    markRead();
  });
  log.addEventListener('scroll', () => {
    if (!session?.inChat) return;
    unread(session.unread);
    markRead();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') refresh();
  });

  form.addEventListener('submit', async event => {
    event.preventDefault();
    const state = session;
    const message = input.value.trim();
    if (!state?.inChat || !message || send.disabled) return;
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
      send.disabled = false;
      input.readOnly = false;
      if (session === state) input.focus({ preventScroll: true });
    }
  });

  function stop() {
    clearTimeout(timer);
    session = null;
    page.hidden = true;
    launch.hidden = true;
    older.hidden = true;
    empty.hidden = true;
    error.hidden = true;
    list.replaceChildren();
    form.reset();
    unread(0);
  }

  return {
    stop,
    start(user, inChat) {
      stop();
      session = { userId: user.id, inChat, newest: 0, oldest: 0, readThrough: 0, unread: 0 };
      page.hidden = !inChat;
      if (inChat) {
        empty.textContent = 'در حال دریافت پیام‌ها…';
        empty.hidden = false;
      }
      launch.hidden = inChat;
      find('workspace').classList.toggle('has-chat-launch', !inChat);
      refresh();
    },
  };
}
