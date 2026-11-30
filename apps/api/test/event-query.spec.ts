import type { Event } from '@campusflow/contracts';
import { dayBounds, eventOverlapsRange } from '@campusflow/domain';
import { storedEventBounds, storedEventWindow } from '../src/integrations/events/event-query';

// The SQL window must never drop an event the exact local-time filter would keep (#185).
type Timing = Event['timing'];
const inWindow = (timing: Timing, range: { from?: string; through?: string }) => {
  const stored = storedEventBounds(timing), window = storedEventWindow(range);
  return (!window.sortAt || stored.sortAt < window.sortAt.lt) && (!window.endAt || stored.endAt >= window.endAt.gte);
};
const exact = (timing: Timing, range: { from?: string; through?: string }, timeZone: string) =>
  eventOverlapsRange(timing.kind === 'timed' ? { ...timing, endsAt: timing.endsAt ?? undefined } : timing, range.from, range.through, timeZone);

describe('stored event bounds', () => {
  it('stores a timed event’s start and end, or its start twice when it has no end', () => {
    expect(storedEventBounds({ kind: 'timed', startsAt: '2026-03-08T07:00:00Z', endsAt: '2026-03-08T09:30:00Z' }))
      .toEqual({ sortAt: new Date('2026-03-08T07:00:00Z'), endAt: new Date('2026-03-08T09:30:00Z') });
    expect(storedEventBounds({ kind: 'timed', startsAt: '2026-03-08T07:00:00Z', endsAt: null }))
      .toEqual({ sortAt: new Date('2026-03-08T07:00:00Z'), endAt: new Date('2026-03-08T07:00:00Z') });
  });
  it('stores all-day dates at UTC midnight, end exclusive', () => {
    expect(storedEventBounds({ kind: 'allDay', startDate: '2026-03-07', endDateExclusive: '2026-03-10' }))
      .toEqual({ sortAt: new Date('2026-03-07T00:00:00Z'), endAt: new Date('2026-03-10T00:00:00Z') });
  });
  it('leaves an open side of the range unbounded', () => {
    expect(storedEventWindow({})).toEqual({});
    expect(Object.keys(storedEventWindow({ from: '2026-03-08T07:00:00Z' }))).toEqual(['endAt']);
  });
});

describe('stored event window', () => {
  // UTC-12 to UTC+14 are the extremes, plus a DST zone on its spring-forward day.
  const zones = ['Etc/GMT+12', 'Pacific/Kiritimati', 'America/Edmonton', 'UTC'];
  const days = ['2026-03-07', '2026-03-08', '2026-03-09', '2026-03-10'];
  const timings: Timing[] = [
    ...['2026-03-06', '2026-03-07', '2026-03-08', '2026-03-09', '2026-03-10'].flatMap(start => [
      { kind: 'allDay' as const, startDate: start, endDateExclusive: addDay(start) },
      { kind: 'allDay' as const, startDate: start, endDateExclusive: '2026-03-12' },
    ]),
    { kind: 'allDay', startDate: '2026-01-05', endDateExclusive: '2026-04-30' },
    ...['2026-03-07T10:00:00Z', '2026-03-08T00:00:00Z', '2026-03-08T07:00:00Z', '2026-03-08T13:59:00Z', '2026-03-09T11:00:00Z', '2026-03-10T12:00:00Z']
      .flatMap(startsAt => [{ kind: 'timed' as const, startsAt, endsAt: null }, { kind: 'timed' as const, startsAt, endsAt: new Date(Date.parse(startsAt) + 3 * 3600000).toISOString() }]),
    { kind: 'timed', startsAt: '2026-02-01T00:00:00Z', endsAt: '2026-03-20T00:00:00Z' },
  ];
  it('keeps every event that overlaps a local-day range in any zone', () => {
    for (const timeZone of zones) for (const day of days) {
      const range = { from: dayBounds(day, timeZone).start, through: dayBounds(addDay(day), timeZone).start };
      for (const timing of timings) if (exact(timing, range, timeZone)) expect({ timeZone, day, timing, kept: inWindow(timing, range) }).toMatchObject({ kept: true });
    }
  });
  it('keeps every event that overlaps a range given as instants', () => {
    // GET /events also accepts instant bounds, which need not fall on a local midnight.
    const instants = ['2026-03-07T18:00:00Z', '2026-03-08T07:00:00Z', '2026-03-08T11:30:00Z', '2026-03-08T23:00:00Z', '2026-03-09T06:00:00Z', '2026-03-09T20:00:00Z'];
    let kept = 0;
    for (const timeZone of zones) for (const from of instants) for (const through of instants.filter(value => value > from)) {
      for (const timing of timings) if (exact(timing, { from, through }, timeZone)) {
        kept++; expect({ timeZone, from, through, timing, kept: inWindow(timing, { from, through }) }).toMatchObject({ kept: true });
      }
    }
    expect(kept).toBeGreaterThan(0);
  });
  it('excludes events far outside the range', () => {
    const range = { from: '2026-03-08T07:00:00Z', through: '2026-03-09T06:00:00Z' };
    expect(inWindow({ kind: 'allDay', startDate: '2026-02-01', endDateExclusive: '2026-02-02' }, range)).toBe(false);
    expect(inWindow({ kind: 'timed', startsAt: '2026-03-20T12:00:00Z', endsAt: null }, range)).toBe(false);
  });
});

function addDay(date: string) {
  return new Date(Date.parse(`${date}T00:00:00Z`) + 86400000).toISOString().slice(0, 10);
}
