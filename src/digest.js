import { summarize } from './analytics.js';

const dayIn = (ms, tz) => new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms));
const hourIn = (ms, tz) => Number(new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', hour12: false }).format(new Date(ms))) % 24;
const timeIn = (ms, tz) => new Intl.DateTimeFormat('en-IN', { timeZone: tz, hour: 'numeric', minute: '2-digit' }).format(new Date(ms));

/** The text of one user's morning summary, or '' when there is nothing worth sending. */
export function digestText(store, user, now, tz) {
  const y = summarize(store.activitySince(user.id, 3), { days: 2, now }).days[0]; // yesterday (UTC day of the activity log)
  const today = dayIn(now, tz);
  const events = store.listEvents(user.id).filter((e) => dayIn(e.start_at, tz) === today && e.start_at > now).sort((a, b) => a.start_at - b.start_at);
  if (!y.lives && !events.length) return '';
  const lines = ['☀️ Vivid Stream: आज का सार'];
  if (y.lives) lines.push(`कल: ${y.lives} लाइव, ${y.minutes} मिनट${y.peak ? `, सबसे ज़्यादा ${y.peak} दर्शक` : ''}.`);
  for (const e of events.slice(0, 5)) lines.push(`आज ${timeIn(e.start_at, tz)}: "${e.title}" (${e.regs} रजिस्ट्रेशन)`);
  return lines.join('\n');
}

/** Once a day, after the chosen hour, sends each user who switched it on their summary by WhatsApp. */
export class DailyDigest {
  constructor({ store, notifier, now = Date.now, tz = 'Asia/Kolkata', hour = 9 }) { Object.assign(this, { store, notifier, now, tz, hour }); }
  start() { this.timer = setInterval(() => this.tick().catch(() => {}), 10 * 60000); this.timer.unref?.(); }
  stop() { clearInterval(this.timer); }
  async tick() {
    const t = this.now(); const today = dayIn(t, this.tz);
    if (hourIn(t, this.tz) < this.hour || this.store.getSetting('digest_last') === today) return 0;
    this.store.setSetting('digest_last', today);
    let sent = 0;
    for (const u of this.store.listUsers()) {
      const full = this.store.getUser(u.id);
      if (!full.active || !full.digest) continue;
      const text = digestText(this.store, full, t, this.tz);
      if (!text) continue;
      await this.notifier.send(full.id, text).catch(() => {}); sent += 1;
    }
    return sent;
  }
}
