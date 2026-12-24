import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);

const SIGN_IN = 'Google Calendar could not be read. Run `gws auth login` to sign in again';

/**
 * Today's and tomorrow's Google Calendar events, read through the gws CLI's existing logins.
 * gws keeps one account per config folder, so each extra account is another folder.
 */
export function createCalendar({
  command = process.env.GWS_COMMAND || 'gws',
  configDirs = (process.env.GWS_CONFIG_DIRS || '').split(path.delimiter).filter(Boolean),
} = {}) {
  const logins = configDirs.length ? configDirs : [null];
  let cache = null;

  async function load(configDir) {
    const from = new Date();
    from.setHours(0, 0, 0, 0);
    const to = new Date(from);
    to.setDate(to.getDate() + 2);
    const query = {
      calendarId: 'primary',
      singleEvents: true,
      orderBy: 'startTime',
      maxResults: 100,
      timeMin: from.toISOString(),
      timeMax: to.toISOString(),
    };
    const { stdout } = await run(command, ['calendar', 'events', 'list', '--params', JSON.stringify(query)], {
      timeout: 20000,
      maxBuffer: 8e6,
      env: configDir ? { ...process.env, GOOGLE_WORKSPACE_CLI_CONFIG_DIR: configDir } : process.env,
    });
    const data = JSON.parse(stdout.slice(stdout.indexOf('{')));
    if (data.error) throw new Error(data.error.message || 'Google Calendar returned an error');
    return (data.items || [])
      .filter((e) => e.status !== 'cancelled' && e.eventType !== 'workingLocation')
      .filter((e) => !e.attendees?.some((a) => a.self && a.responseStatus === 'declined'))
      .map((e) => ({
        id: e.iCalUID + (e.start.dateTime || e.start.date),
        calendar: data.summary || '',
        title: e.summary || 'Busy',
        start: e.start.dateTime || e.start.date,
        end: e.end.dateTime || e.end.date,
        allDay: !e.start.dateTime,
        location: e.location || '',
        joinUrl: e.hangoutLink || e.conferenceData?.entryPoints?.find((p) => p.entryPointType === 'video')?.uri || '',
        url: e.htmlLink || '',
        needsReply: !!e.attendees?.some((a) => a.self && a.responseStatus === 'needsAction'),
      }));
  }

  async function loadAll() {
    const results = await Promise.allSettled(logins.map(load));
    const events = new Map();
    const errors = [];
    results.forEach((r, i) => {
      if (r.status === 'fulfilled') {
        for (const e of r.value) if (!events.has(e.id)) events.set(e.id, e);
      } else if (r.reason.code === 'ENOENT') {
        errors.push('Install the gws command and sign in to show Google Calendar.');
      } else {
        errors.push(SIGN_IN + (logins[i] ? ' (' + path.basename(logins[i]) + ').' : '.'));
      }
    });
    return {
      events: [...events.values()].sort((a, b) => new Date(a.start) - new Date(b.start)),
      errors: [...new Set(errors)],
    };
  }

  return {
    async read() {
      if (!cache || Date.now() - cache.at > 60000) cache = { at: Date.now(), result: loadAll() };
      const current = cache;
      const result = await current.result;
      if (result.errors.length && cache === current) cache = null;
      return result;
    },
  };
}
