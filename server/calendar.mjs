import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);

/** Today's and tomorrow's Google Calendar events, read through the gws CLI's existing login. */
export function createCalendar({ command = process.env.GWS_COMMAND || 'gws' } = {}) {
  let cache = null;

  async function load() {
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
    });
    const data = JSON.parse(stdout.slice(stdout.indexOf('{')));
    if (data.error) throw new Error(data.error.message || 'Google Calendar returned an error');
    return (data.items || [])
      .filter((e) => e.status !== 'cancelled' && e.eventType !== 'workingLocation')
      .filter((e) => !e.attendees?.some((a) => a.self && a.responseStatus === 'declined'))
      .map((e) => ({
        id: e.id,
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

  return {
    async events() {
      if (!cache || Date.now() - cache.at > 60000) cache = { at: Date.now(), events: load() };
      const current = cache;
      try {
        return await current.events;
      } catch (err) {
        if (cache === current) cache = null;
        throw err.code === 'ENOENT'
          ? new Error('Install the gws command and sign in to show Google Calendar.')
          : new Error('Google Calendar could not be read. Run `gws auth login` to sign in again.');
      }
    },
  };
}
