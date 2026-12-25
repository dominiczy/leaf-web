import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

/**
 * Messages from Beeper Desktop, plus a local index that keeps every Slack thread findable.
 * The access token and index live outside the repository, in dataDir.
 */
export function createBeeper({
  port,
  beeperUrl: BEEPER = process.env.BEEPER_URL || 'http://localhost:23373',
  dataDir: DATA = process.env.BEEPER_DATA_DIR || path.join(os.homedir(), '.beeper-inbox'),
  days: DAYS = Number(process.env.THREAD_DAYS || 90),
  threadWorkspace: WORKSPACE = process.env.THREAD_WORKSPACE || '',
}) {
  const ORIGIN = 'http://localhost:' + port;
  const TOKEN_FILE = path.join(DATA, 'token.json');

  fs.mkdirSync(DATA, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(path.join(DATA, 'index.db'));
  fs.chmodSync(path.join(DATA, 'index.db'), 0o600);
  db.exec(`
  PRAGMA journal_mode = WAL;
  CREATE TABLE IF NOT EXISTS chats (id TEXT PRIMARY KEY, title TEXT, account TEXT, newest TEXT, oldest TEXT, complete INTEGER DEFAULT 0);
  CREATE TABLE IF NOT EXISTS messages (
    chat TEXT, id TEXT, ts TEXT, linked TEXT, root TEXT, mine INTEGER, mentioned INTEGER, unread INTEGER,
    hidden INTEGER, body TEXT, json TEXT, PRIMARY KEY (chat, id));
  CREATE INDEX IF NOT EXISTS by_root ON messages (chat, root, ts);
  CREATE INDEX IF NOT EXISTS by_time ON messages (chat, ts);
  CREATE TABLE IF NOT EXISTS reads (chat TEXT, root TEXT, ts TEXT, PRIMARY KEY (chat, root));
`);
  const q = Object.fromEntries(
    Object.entries({
      chatPut:
        'INSERT INTO chats (id, title, account) VALUES (?, ?, ?) ON CONFLICT (id) DO UPDATE SET title = excluded.title, account = excluded.account',
      chat: 'SELECT * FROM chats WHERE id = ?',
      chatRange: 'UPDATE chats SET newest = ?, oldest = ?, complete = ? WHERE id = ?',
      msg: 'SELECT * FROM messages WHERE chat = ? AND id = ?',
      msgPut:
        'INSERT INTO messages (chat, id, ts, linked, root, mine, mentioned, unread, hidden, body, json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (chat, id) DO UPDATE SET ts = excluded.ts, linked = excluded.linked, root = COALESCE(excluded.root, root), mine = excluded.mine, mentioned = excluded.mentioned, unread = excluded.unread, hidden = excluded.hidden, body = excluded.body, json = excluded.json',
      msgDel: 'DELETE FROM messages WHERE chat = ? AND id = ?',
      unresolved: 'SELECT id, linked FROM messages WHERE chat = ? AND linked IS NOT NULL AND root IS NULL',
      setRoot: 'UPDATE messages SET root = ? WHERE chat = ? AND id = ?',
      read: 'INSERT INTO reads (chat, root, ts) VALUES (?, ?, ?) ON CONFLICT (chat, root) DO UPDATE SET ts = excluded.ts',
      thread: 'SELECT * FROM messages WHERE chat = ? AND (id = ? OR root = ?) AND hidden = 0 ORDER BY ts, id',
    }).map(([k, v]) => [k, db.prepare(v)]),
  );

  let token = null;
  let selfIDs = new Set();
  let accounts = [];
  let sync = { running: false, done: 0, total: 0, error: null };
  try {
    token = JSON.parse(fs.readFileSync(TOKEN_FILE, 'utf8')).access_token;
  } catch {}

  async function beeper(pathname, { method = 'GET', body, headers, raw } = {}) {
    if (!token) throw new ApiError(401, 'Not connected to Beeper');
    let res;
    try {
      res = await fetch(BEEPER + pathname, {
        method,
        headers: {
          Authorization: 'Bearer ' + token,
          ...(body ? { 'Content-Type': 'application/json' } : {}),
          ...headers,
        },
        body: body ? JSON.stringify(body) : undefined,
      });
    } catch {
      throw new ApiError(503, 'Beeper Desktop is not running');
    }
    if (raw) return res;
    if (!res.ok) {
      const detail = await res.text();
      let message = detail.slice(0, 300);
      try {
        const j = JSON.parse(detail);
        message = j.message || j.error?.message || j.error || message;
      } catch {}
      throw new ApiError(res.status, String(message));
    }
    const text = await res.text();
    return text ? JSON.parse(text) : null;
  }
  const enc = encodeURIComponent;
  const params = (o) => {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(o))
      for (const x of [v].flat()) if (x !== undefined && x !== null && x !== '') p.append(k, x);
    return p.toString();
  };

  const isSlack = (a) => /slack/i.test((a.bridge?.type || '') + ' ' + (a.network || '') + ' ' + a.accountID);
  const slackIDs = () => accounts.filter(isSlack).map((a) => a.accountID);
  const accountName = (a) => a.user?.displayText?.split(' - ')[0] || a.user?.fullName || a.user?.username;
  /** SQL that limits the thread lists to the chosen Slack workspace. */
  const inWorkspace = (alsoChat = '') =>
    WORKSPACE
      ? ' AND (c.account IN (' +
        accounts
          .filter((a) => isSlack(a) && accountName(a)?.toLowerCase() === WORKSPACE.toLowerCase())
          .map((a) => "'" + a.accountID.replaceAll("'", "''") + "'")
          .join(',') +
        ") OR c.id = '" +
        alsoChat.replaceAll("'", "''") +
        "')"
      : '';
  const loadAccounts = async () => {
    if (!accounts.length) accounts = await beeper('/v1/accounts');
  };
  const plain = (s = '') =>
    s
      .replace(/<br\s*\/?>|<\/(p|div|li|pre|blockquote)>/gi, ' ')
      .replace(/<[^>]+>/g, '')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/&nbsp;/g, ' ')
      .replace(/&amp;/g, '&')
      .replace(/\s+/g, ' ')
      .trim();

  function store(chat, m) {
    if (m.sendStatus?.status === 'PENDING') return;
    const mentioned = (m.mentions || []).some((x) => selfIDs.has(x)) ? 1 : 0;
    const hidden = m.isHidden || m.isDeleted || m.type === 'REACTION' ? 1 : 0;
    const body = [m.senderName, plain(m.text), ...(m.attachments || []).map((a) => a.fileName)]
      .filter(Boolean)
      .join(' ');
    q.msgPut.run(
      chat,
      m.id,
      m.timestamp,
      m.linkedMessageID || null,
      null,
      m.isSender ? 1 : 0,
      mentioned,
      m.isUnread ? 1 : 0,
      hidden,
      body,
      JSON.stringify(m),
    );
  }
  function storeAll(chat, items) {
    db.exec('BEGIN');
    try {
      for (const m of items) store(chat, m);
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  }

  async function resolveRoots(chat) {
    for (const row of q.unresolved.all(chat)) {
      const seen = new Set([row.id]);
      let id = row.linked;
      while (!seen.has(id)) {
        seen.add(id);
        let parent = q.msg.get(chat, id);
        if (!parent) {
          try {
            const m = await beeper('/v1/chats/' + enc(chat) + '/messages/' + enc(id));
            if (m.id !== id) {
              id = m.id;
              seen.add(id);
            }
            store(chat, m);
            parent = q.msg.get(chat, id);
          } catch (e) {
            if (e.status !== 404) throw e;
          }
        }
        if (!parent?.linked) break;
        if (parent.root) {
          id = parent.root;
          break;
        }
        id = parent.linked;
      }
      q.setRoot.run(id, chat, row.id);
    }
  }

  const syncing = new Map();
  function syncChat(chat, since) {
    const prev = syncing.get(chat.id) || Promise.resolve();
    const next = prev.catch(() => {}).then(() => doSync(chat, since));
    syncing.set(chat.id, next);
    return next.finally(() => {
      if (syncing.get(chat.id) === next) syncing.delete(chat.id);
    });
  }
  async function doSync(chat, since) {
    q.chatPut.run(chat.id, chat.title, chat.accountID);
    const known = q.chat.get(chat.id);
    const upToDate = known.newest && chat.lastActivity && chat.lastActivity <= known.newest;
    const deepEnough = known.complete || (known.oldest && known.oldest <= since);
    if (upToDate && deepEnough) return;
    let cursor,
      newest = known.newest,
      oldest = known.oldest,
      complete = 0;
    const base = '/v1/chats/' + enc(chat.id) + '/messages';
    while (true) {
      const page = await beeper(base + (cursor ? '?' + params({ cursor, direction: 'before' }) : ''));
      if (page.items.length) {
        storeAll(chat.id, page.items);
        const times = page.items.map((m) => m.timestamp).sort();
        if (!newest || times.at(-1) > newest) newest = times.at(-1);
        if (!oldest || times[0] < oldest) oldest = times[0];
        if (times[0] < since || (deepEnough && known.newest && times[0] < known.newest)) break;
      }
      if (!page.hasMore || !page.oldestCursor || page.oldestCursor === cursor) {
        complete = 1;
        break;
      }
      cursor = page.oldestCursor;
    }
    await resolveRoots(chat.id);
    q.chatRange.run(newest, oldest, known.complete || complete, chat.id);
  }

  async function syncAll() {
    if (sync.running || !token) return;
    sync = { running: true, done: 0, total: 0, error: null };
    push('sync', sync);
    try {
      accounts = await beeper('/v1/accounts');
      selfIDs = new Set(accounts.map((a) => a.user?.id).filter(Boolean));
      const since = new Date(Date.now() - DAYS * 864e5).toISOString();
      const ids = slackIDs();
      const queue = [];
      if (ids.length) {
        let cursor;
        while (true) {
          const page = await beeper(
            '/v1/chats?' + params({ accountIDs: ids, limit: 200, cursor, direction: cursor && 'before' }),
          );
          queue.push(...page.items.filter((c) => !c.lastActivity || c.lastActivity > since));
          const last = page.items.at(-1)?.lastActivity;
          if (!page.hasMore || !page.oldestCursor || (last && last < since)) break;
          cursor = page.oldestCursor;
        }
      }
      for (const c of queue) for (const p of c.participants?.items || []) if (p.isSelf) selfIDs.add(p.id);
      sync.total = queue.length;
      let failed = 0;
      await Promise.all(
        Array.from({ length: 4 }, async () => {
          for (let c; (c = queue.shift());) {
            try {
              await syncChat(c, since);
            } catch (e) {
              if (e.status === 401 || e.status === 503) throw e;
              failed++;
              console.error('Could not index a channel:', e.message);
            }
            sync.done++;
            push('sync', sync);
          }
        }),
      );
      if (failed)
        sync.error = failed + ' Slack ' + (failed === 1 ? 'chat' : 'chats') + ' could not be indexed';
    } catch (e) {
      sync.error = e.message;
      if (e.status === 401) forget();
    }
    sync.running = false;
    push('sync', sync);
    push('threads', {});
  }

  const THREADS = `
  SELECT r.chat, r.root, c.title, COUNT(*) AS replies, MAX(r.ts) AS latest,
    MAX(r.mine) AS replied, MAX(r.mentioned) AS mentioned,
    COALESCE(o.mine, 0) AS started, COALESCE(o.mentioned, 0) AS rootMentioned,
    SUM(CASE WHEN r.mine = 0 AND r.ts > COALESCE((SELECT MAX(ts) FROM messages x WHERE x.chat = r.chat AND x.root = r.root AND x.mine = 1), '')
      AND CASE WHEN d.ts IS NULL THEN r.unread = 1 ELSE r.ts > d.ts END THEN 1 ELSE 0 END) AS unread,
    o.json AS rootJson, o.hidden AS rootHidden
  FROM messages r JOIN chats c ON c.id = r.chat
  LEFT JOIN messages o ON o.chat = r.chat AND o.id = r.root
  LEFT JOIN reads d ON d.chat = r.chat AND d.root = r.root
  WHERE r.root IS NOT NULL AND r.hidden = 0`;

  function threadList({ filter, chat, query, offset = 0, limit = 60, roots }) {
    const args = [];
    let sql = THREADS;
    if (chat) {
      sql += ' AND r.chat = ?';
      args.push(chat);
    } else sql += inWorkspace();
    if (roots) {
      sql += ' AND r.root IN (' + roots.map(() => '?').join(',') + ')';
      args.push(...roots);
    }
    for (const word of (query || '').trim().split(/\s+/).filter(Boolean)) {
      sql +=
        " AND (c.title LIKE ? ESCAPE '\\' OR EXISTS (SELECT 1 FROM messages s WHERE s.chat = r.chat AND (s.root = r.root OR s.id = r.root) AND s.hidden = 0 AND s.body LIKE ? ESCAPE '\\'))";
      const like = '%' + word.replace(/[\\%_]/g, '\\$&') + '%';
      args.push(like, like);
    }
    sql += ' GROUP BY r.chat, r.root';
    const mine = '(replied = 1 OR started = 1 OR mentioned = 1 OR rootMentioned = 1)';
    let outer = 'SELECT * FROM (' + sql + ')';
    if (filter === 'unread') outer += ' WHERE unread > 0';
    if (filter === 'mine') outer += ' WHERE ' + mine;
    outer += ' ORDER BY latest DESC LIMIT ? OFFSET ?';
    const rows = db.prepare(outer).all(...args, limit, offset);
    const last = db.prepare(
      'SELECT json FROM messages WHERE chat = ? AND root = ? AND hidden = 0 ORDER BY ts DESC, id DESC LIMIT 1',
    );
    const people = db.prepare(
      "SELECT DISTINCT json_extract(json, '$.senderID') AS id, json_extract(json, '$.senderName') AS name FROM messages WHERE chat = ? AND root = ? AND hidden = 0 LIMIT 4",
    );
    return rows.map(({ rootJson, rootHidden, ...t }) => ({
      ...t,
      mine: !!(t.replied || t.started || t.mentioned || t.rootMentioned),
      rootMessage: rootJson && !rootHidden ? JSON.parse(rootJson) : null,
      lastMessage: JSON.parse(last.get(t.chat, t.root).json),
      people: people.all(t.chat, t.root),
    }));
  }
  const threadChannels = (chat) =>
    db
      .prepare(
        'SELECT c.id, c.title, COUNT(DISTINCT m.root) AS threads FROM messages m JOIN chats c ON c.id = m.chat WHERE m.root IS NOT NULL AND m.hidden = 0' +
          inWorkspace(chat) +
          ' GROUP BY c.id ORDER BY c.title COLLATE NOCASE',
      )
      .all();
  const unreadMine = () =>
    db
      .prepare(
        'SELECT COUNT(*) AS n FROM (SELECT * FROM (' +
          THREADS +
          inWorkspace() +
          ' GROUP BY r.chat, r.root) WHERE unread > 0 AND (replied = 1 OR started = 1 OR mentioned = 1 OR rootMentioned = 1))',
      )
      .get().n;

  const clients = new Set();
  function push(event, data) {
    for (const c of clients) c.write('event: ' + event + '\ndata: ' + JSON.stringify(data) + '\n\n');
  }

  let ws, retry;
  function listen() {
    clearTimeout(retry);
    if (!token) return;
    ws?.close();
    const sock = (ws = new WebSocket(BEEPER.replace(/^http/, 'ws') + '/v1/ws', {
      headers: { Authorization: 'Bearer ' + token },
    }));
    sock.onopen = () => {
      sock.send(JSON.stringify({ type: 'subscriptions.set', requestID: 'all', chatIDs: ['*'] }));
      push('live', { live: true });
      syncAll();
    };
    sock.onmessage = async (e) => {
      try {
        const ev = JSON.parse(e.data);
        if (!ev.chatID) return;
        const known = q.chat.get(ev.chatID);
        if (ev.type === 'message.upserted') {
          for (const m of ev.entries || [])
            if (known || slackIDs().includes(m.accountID)) {
              if (!known) {
                const c = await beeper('/v1/chats/' + enc(ev.chatID));
                q.chatPut.run(c.id, c.title, c.accountID);
              }
              store(ev.chatID, m);
              await resolveRoots(ev.chatID);
            }
        }
        if (ev.type === 'message.deleted' && known)
          for (const id of ev.ids || []) q.msgDel.run(ev.chatID, id);
        push('change', { type: ev.type, chatID: ev.chatID, slack: !!known });
      } catch (err) {
        console.error('Live update failed:', err.message);
      }
    };
    sock.onerror = () => {};
    sock.onclose = () => {
      if (ws === sock) {
        push('live', { live: false });
        retry = setTimeout(listen, 5000);
      }
    };
  }

  function forget() {
    token = null;
    fs.rmSync(TOKEN_FILE, { force: true });
    ws?.close();
    push('auth', {});
  }

  const logins = new Map();
  async function connect(res) {
    const r = await fetch(BEEPER + '/oauth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        client_name: 'Leaf Web',
        redirect_uris: [ORIGIN + '/api/beeper/callback'],
        scope: 'read write',
      }),
    }).catch(() => {
      throw new ApiError(503, 'Beeper Desktop is not running');
    });
    if (!r.ok) throw new ApiError(502, 'Beeper refused the connection request');
    const { client_id } = await r.json();
    const verifier = crypto.randomBytes(32).toString('base64url');
    const state = crypto.randomBytes(16).toString('base64url');
    logins.set(state, { verifier, client_id });
    redirect(
      res,
      BEEPER +
        '/oauth/authorize?' +
        params({
          client_id,
          state,
          response_type: 'code',
          scope: 'read write',
          redirect_uri: ORIGIN + '/api/beeper/callback',
          code_challenge: crypto.createHash('sha256').update(verifier).digest('base64url'),
          code_challenge_method: 'S256',
        }),
    );
  }
  async function callback(url, res) {
    const login = logins.get(url.searchParams.get('state'));
    const code = url.searchParams.get('code');
    if (!login || !code) return redirect(res, '/?view=messages&denied=1');
    logins.delete(url.searchParams.get('state'));
    const r = await fetch(BEEPER + '/oauth/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: params({
        grant_type: 'authorization_code',
        code,
        code_verifier: login.verifier,
        client_id: login.client_id,
      }),
    });
    if (!r.ok) throw new ApiError(502, 'Beeper did not issue an access token');
    const t = await r.json();
    fs.writeFileSync(TOKEN_FILE, JSON.stringify(t), { mode: 0o600 });
    token = t.access_token;
    listen();
    redirect(res, '/?view=messages');
  }

  function redirect(res, to) {
    res.writeHead(302, { Location: to });
    res.end();
  }
  function json(res, data, status = 200) {
    res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(data));
  }
  async function readBody(req, max) {
    const parts = [];
    let size = 0;
    for await (const p of req) {
      size += p.length;
      if (size > max) throw new ApiError(413, 'File is too large');
      parts.push(p);
    }
    return Buffer.concat(parts);
  }

  const latest = (items) =>
    items
      .filter((m) => !m.isHidden && !m.isDeleted && m.type !== 'REACTION')
      .sort((a, b) => b.timestamp.localeCompare(a.timestamp))[0];

  /** Beeper has no filter for pinned chats, so find them by reading every account's list, at most twice a minute. */
  let pins = { at: 0, ids: [] };
  async function pinnedChats(accountIDs) {
    if (Date.now() - pins.at > 30000) {
      await loadAccounts();
      const ids = accounts.map(async ({ accountID }) => {
        const found = [];
        let cursor;
        do {
          const page = await beeper(
            '/v1/chats?' + params({ limit: 200, accountIDs: accountID, cursor, direction: cursor && 'before' }),
          ).catch((e) => {
            if (e.status === 500) return { items: [] };
            throw e;
          });
          for (const c of page.items) if (c.isPinned) found.push(c.id);
          cursor = page.hasMore && page.oldestCursor !== cursor ? page.oldestCursor : null;
        } while (cursor);
        return found;
      });
      pins = { at: Date.now(), ids: (await Promise.all(ids)).flat() };
    }
    const chats = await Promise.all(pins.ids.map((id) => beeper('/v1/chats/' + enc(id)).catch(() => null)));
    return chats
      .filter((c) => c?.isPinned && !c.isArchived && !c.isLowPriority && (!accountIDs || accountIDs.includes(c.accountID)))
      .sort((a, b) => (b.lastActivity || '').localeCompare(a.lastActivity || ''));
  }

  const routes = {
    'GET /state': async () => {
      if (!token) return { connected: false };
      await loadAccounts();
      return {
        connected: true,
        sync,
        days: DAYS,
        unreadThreads: unreadMine(),
        accounts: accounts.map((a) => ({
          id: a.accountID,
          network: a.network || a.bridge?.type,
          status: a.status,
          statusText: a.statusText,
          slack: isSlack(a),
          name: accountName(a),
        })),
      };
    },
    'GET /chats': async ({ query }) => {
      const { q: text, account, cursor, inbox } = query;
      const search = {
        limit: 50,
        cursor,
        direction: cursor && 'before',
        accountIDs: account ? account.split(',') : undefined,
      };
      if (text) return beeper('/v1/chats/search?' + params({ ...search, query: text }));
      const page = await beeper('/v1/chats/search?' + params({ ...search, inbox: inbox || 'primary' }));
      if (!inbox) {
        page.items = page.items.filter((c) => !c.isPinned);
        if (!cursor) page.items.unshift(...(await pinnedChats(search.accountIDs)));
      }
      if (cursor) return page;
      const byID = new Map();
      await Promise.all(
        [...new Set(page.items.map((c) => c.accountID))].map(async (id) => {
          try {
            const listed = await beeper('/v1/chats?' + params({ limit: 200, accountIDs: id }));
            for (const c of listed.items)
              if (c.preview?.text && !c.preview.isHidden && c.preview.type !== 'REACTION')
                byID.set(c.id, c.preview);
          } catch (e) {
            if (e.status !== 500) throw e;
          }
        }),
      );
      return {
        ...page,
        items: await Promise.all(
          page.items.map(async (c) => {
            if (byID.has(c.id)) return { ...c, preview: byID.get(c.id) };
            const recent = await beeper('/v1/chats/' + enc(c.id) + '/messages').catch(() => ({ items: [] }));
            return { ...c, preview: latest(recent.items) };
          }),
        ),
      };
    },
    'GET /notion': () => ({
      items: db
        .prepare(
          "SELECT json FROM messages WHERE hidden = 0 AND chat = (SELECT id FROM chats WHERE title LIKE 'Notion%' ORDER BY newest DESC LIMIT 1) ORDER BY ts DESC LIMIT 8",
        )
        .all()
        .map((r) => JSON.parse(r.json)),
    }),
    'GET /chat': ({ query }) => beeper('/v1/chats/' + enc(query.id) + '?maxParticipantCount=500'),
    'GET /messages': async ({ query }) => {
      const { chat, cursor, slack } = query;
      if (!slack)
        return beeper(
          '/v1/chats/' +
            enc(chat) +
            '/messages' +
            (cursor ? '?' + params({ cursor, direction: 'before' }) : ''),
        );
      if (!cursor)
        await syncChat(
          await beeper('/v1/chats/' + enc(chat)),
          new Date(Date.now() - DAYS * 864e5).toISOString(),
        );
      const rows = db
        .prepare(
          'SELECT id, ts, json FROM messages WHERE chat = ? AND linked IS NULL AND hidden = 0 AND ts < ? ORDER BY ts DESC, id DESC LIMIT 50',
        )
        .all(chat, cursor || '9999');
      const threads = rows.length ? threadList({ chat, roots: rows.map((r) => r.id), limit: 50 }) : [];
      const byRoot = new Map(
        threads.map((t) => [
          t.root,
          { replies: t.replies, latest: t.latest, unread: t.unread, people: t.people },
        ]),
      );
      return {
        items: rows.reverse().map((r) => ({ ...JSON.parse(r.json), thread: byRoot.get(r.id) })),
        hasMore: rows.length === 50,
        oldestCursor: rows[0]?.ts,
      };
    },
    'GET /message': ({ query }) => beeper('/v1/chats/' + enc(query.chat) + '/messages/' + enc(query.id)),
    'GET /threads': async ({ query }) => {
      await loadAccounts();
      return {
        items: threadList({
          filter: query.filter,
          chat: query.chat,
          query: query.q,
          offset: Number(query.offset) || 0,
        }),
        channels: threadChannels(query.chat),
        unreadThreads: unreadMine(),
      };
    },
    'GET /thread': ({ query }) => ({
      title: q.chat.get(query.chat)?.title,
      readTo:
        db.prepare('SELECT ts FROM reads WHERE chat = ? AND root = ?').get(query.chat, query.root)?.ts ||
        null,
      items: q.thread.all(query.chat, query.root, query.root).map((r) => JSON.parse(r.json)),
    }),
    'POST /thread/read': ({ body }) => {
      const rows = q.thread.all(body.chat, body.root, body.root);
      const latest = rows.at(-1)?.ts;
      if (body.unread)
        q.read.run(
          body.chat,
          body.root,
          rows
            .filter((r) => !r.mine && r.root)
            .at(-1)
            ?.ts.replace(/.$/, '') || '',
        );
      else if (latest) q.read.run(body.chat, body.root, latest);
      push('threads', {});
      return { ok: true };
    },
    'POST /send': ({ body }) =>
      beeper('/v1/chats/' + enc(body.chat) + '/messages', {
        method: 'POST',
        body: {
          text: body.text || undefined,
          replyToMessageID: body.replyTo || undefined,
          attachment: body.attachment || undefined,
        },
      }),
    'POST /react': ({ body }) =>
      beeper(
        '/v1/chats/' +
          enc(body.chat) +
          '/messages/' +
          enc(body.id) +
          '/reactions' +
          (body.remove ? '/' + enc(body.key) : ''),
        body.remove ? { method: 'DELETE' } : { method: 'POST', body: { reactionKey: body.key } },
      ),
    'POST /chat/read': async ({ body }) => {
      const path = '/v1/chats/' + enc(body.chat);
      try {
        await beeper(path + '/read', { method: 'POST', body: {} });
      } catch (e) {
        if (e.status !== 500) throw e;
        // Beeper cannot always work out the last message of a chat marked unread by hand, so name it.
        const messageID = latest((await beeper(path + '/messages')).items)?.id;
        if (!messageID) throw e;
        await beeper(path + '/read', { method: 'POST', body: { messageID } });
      }
      return { ok: true };
    },
    'POST /chat/unread': async ({ body }) => {
      await beeper('/v1/chats/' + enc(body.chat) + '/unread', { method: 'POST', body: {} });
      return { ok: true };
    },
    'POST /chat/update': async ({ body }) => {
      const fields = ['isPinned', 'isMuted', 'isLowPriority', 'isArchived'].filter((k) => typeof body[k] === 'boolean');
      if (!fields.length) throw new ApiError(400, 'Nothing to change');
      await beeper('/v1/chats/' + enc(body.chat), {
        method: 'PATCH',
        body: Object.fromEntries(fields.map((k) => [k, body[k]])),
      });
      if (fields.includes('isPinned')) pins.at = 0;
      // Beeper sends no live event when a chat is muted.
      push('change', { type: 'chat.updated', chatID: body.chat });
      return { ok: true };
    },
    'POST /chat/remind': async ({ body }) => {
      const path = '/v1/chats/' + enc(body.chat) + '/reminders';
      if (body.at) await beeper(path, { method: 'POST', body: { reminder: { remindAt: body.at } } });
      else await beeper(path, { method: 'DELETE' });
      return { ok: true };
    },
    'POST /focus': ({ body }) =>
      beeper('/v1/focus', { method: 'POST', body: { chatID: body.chat, messageID: body.id || undefined } }),
    'POST /sync': () => {
      syncAll();
      return { ok: true };
    },
  };

  const HOSTS = new Set(['localhost:' + port, '127.0.0.1:' + port]);

  async function route(req, res, url) {
    if (!HOSTS.has(req.headers.host)) throw new ApiError(403, 'Forbidden');
    const name = url.pathname.slice('/api/beeper'.length);
    const site = req.headers['sec-fetch-site'];
    if (name !== '/connect' && name !== '/callback' && site && site !== 'same-origin')
      throw new ApiError(403, 'Forbidden');
    if (req.method === 'POST' && req.headers['x-leaf'] !== '1') throw new ApiError(403, 'Forbidden');
    if (name === '/connect') return connect(res);
    if (name === '/callback') return callback(url, res);

    if (name === '/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
      res.write('event: live\ndata: ' + JSON.stringify({ live: ws?.readyState === 1 }) + '\n\n');
      clients.add(res);
      req.on('close', () => clients.delete(res));
      return;
    }
    if (name === '/asset') {
      const r = await beeper('/v1/assets/serve?' + params({ url: url.searchParams.get('url') }), {
        raw: true,
        headers: req.headers.range ? { Range: req.headers.range } : {},
      });
      const type = r.headers.get('content-type') || 'application/octet-stream';
      const headers = {
        'Content-Type': type,
        'Cache-Control': 'private, max-age=86400',
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "sandbox; default-src 'none'",
      };
      for (const h of ['content-length', 'content-range', 'accept-ranges'])
        if (r.headers.get(h)) headers[h] = r.headers.get(h);
      if (!/^(image\/(?!svg)|video\/|audio\/)/.test(type))
        headers['Content-Disposition'] =
          "attachment; filename*=UTF-8''" + enc(url.searchParams.get('name') || 'file');
      res.writeHead(r.status, headers);
      if (r.body)
        for await (const chunk of r.body)
          if (!res.write(chunk))
            await new Promise((ok) => {
              res.once('drain', ok);
              res.once('close', ok);
            });
      return res.end();
    }
    if (name === '/upload' && req.method === 'POST') {
      const content = (await readBody(req, 100e6)).toString('base64');
      return json(
        res,
        await beeper('/v1/assets/upload/base64', {
          method: 'POST',
          body: {
            content,
            fileName: url.searchParams.get('name') || undefined,
            mimeType: req.headers['content-type'] || undefined,
          },
        }),
      );
    }
    const run = routes[req.method + ' ' + name];
    if (!run) throw new ApiError(404, 'Not found');
    const body = req.method === 'POST' ? JSON.parse((await readBody(req, 1e6)).toString() || '{}') : null;
    return json(res, await run({ query: Object.fromEntries(url.searchParams), body }));
  }

  listen();

  return {
    handle: (req, res, url) =>
      route(req, res, url).catch((e) => {
        if (e.status === 401 && token) forget();
        if (!e.status) console.error(e);
        if (res.headersSent) return res.destroy();
        json(res, { error: e.status ? e.message : 'Something went wrong' }, e.status || 500);
      }),
  };
}
