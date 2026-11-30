import { distributeStudyDates, studyWindows } from '../src';

// Limits and edge cases of study planning (ADR 005): study hours are 08:00–20:00 in the
// account's zone, commitments get a transition buffer, and invalid input is refused.
const base = { date: '2026-10-23', timeZone: 'UTC', now: '2026-10-23T06:00:00Z', busy: [] as { startsAt: string; endsAt: string }[], minimumMinutes: 30 };
const at = (time: string) => `2026-10-23T${time}:00Z`;
const busy = (from: string, to: string) => ({ startsAt: at(from), endsAt: at(to) });
const windows = (change: Partial<typeof base> & { bufferMinutes?: number }) =>
  studyWindows({ ...base, ...change }).map(item => `${item.startsAt.slice(11, 16)}-${item.endsAt.slice(11, 16)} ${item.minutes}`);

describe('study windows', () => {
  it.each([0, 721, 1.5])('refuses a study duration of %d minutes', minimumMinutes => {
    expect(() => studyWindows({ ...base, minimumMinutes })).toThrow('Invalid study duration');
  });
  it.each([-1, 121, 2.5])('refuses a transition buffer of %d minutes', bufferMinutes => {
    expect(() => studyWindows({ ...base, bufferMinutes })).toThrow('Invalid transition buffer');
  });

  it('accepts the outer limits and offers the whole free day', () => {
    expect(windows({ minimumMinutes: 720, bufferMinutes: 120 })).toEqual(['08:00-20:00 720']);
    expect(windows({ minimumMinutes: 1, bufferMinutes: 0, busy: [busy('21:00', '22:00')] })).toEqual(['08:00-20:00 720']);
  });

  it('has nothing to offer for a past day or once study hours are over', () => {
    expect(windows({ date: '2026-10-22' })).toEqual([]);
    expect(windows({ now: at('20:00') })).toEqual([]);
  });

  it('refuses a commitment that ends before it starts', () => {
    expect(() => studyWindows({ ...base, busy: [busy('10:00', '10:00')] })).toThrow('Commitment end must follow its start');
  });

  it('keeps a buffer around commitments, starts on a quarter hour and sorts commitments first', () => {
    expect(windows({ busy: [busy('15:00', '16:00'), busy('10:00', '11:00')] })).toEqual(['08:00-09:50 110', '11:15-14:50 215', '16:15-20:00 225']);
    expect(windows({ busy: [busy('10:00', '11:00')], bufferMinutes: 0 })).toEqual(['08:00-10:00 120', '11:00-20:00 540']);
  });

  it('merges overlapping commitments, including one inside another', () => {
    expect(windows({ busy: [busy('10:00', '14:00'), busy('11:00', '12:00'), busy('13:30', '15:00')] })).toEqual(['08:00-09:50 110', '15:15-20:00 285']);
  });

  it('keeps a window exactly as long as the minimum, but not a shorter one', () => {
    expect(windows({ minimumMinutes: 110, busy: [busy('10:00', '19:50')] })).toEqual(['08:00-09:50 110']);
    expect(windows({ minimumMinutes: 111, busy: [busy('10:00', '19:50')] })).toEqual([]);
  });

  it('starts from now when study hours have begun', () => {
    expect(windows({ now: at('13:05') })).toEqual(['13:15-20:00 405']);
  });
});

describe('study day distribution', () => {
  const plan = { from: '2026-10-19', through: '2026-10-30', count: 3, weekdays: [1, 3, 5] };
  it.each([
    [{ through: '2026-10-18' }, 'The finish date must be on or after the start date.'],
    [{ through: '2027-01-18' }, 'Choose a study range of up to 90 days.'],
    [{ count: 0 }, 'Choose 1–12 sessions.'], [{ count: 13 }, 'Choose 1–12 sessions.'], [{ count: 1.5 }, 'Choose 1–12 sessions.'],
    [{ weekdays: [] }, 'Choose at least one study weekday.'], [{ weekdays: [0] }, 'Choose at least one study weekday.'],
    [{ weekdays: [8] }, 'Choose at least one study weekday.'], [{ weekdays: [1, 2.5] }, 'Choose at least one study weekday.'],
    [{ through: '2026-10-20', weekdays: [6, 7] }, 'No selected weekdays fall inside this date range.'],
  ])('refuses %j', (change, message) => {
    expect(() => distributeStudyDates({ ...plan, ...change })).toThrow(message);
  });

  it('accepts a 90-day range, twelve sessions, Sunday and a single day', () => {
    expect(distributeStudyDates({ ...plan, through: '2027-01-17', count: 12, weekdays: [7] })).toHaveLength(12);
    expect(distributeStudyDates({ ...plan, through: '2026-10-19', count: 1, weekdays: [1] })).toEqual(['2026-10-19']);
  });

  it('spreads sessions evenly over the chosen weekdays, from the first to the last', () => {
    expect(distributeStudyDates(plan)).toEqual(['2026-10-19', '2026-10-26', '2026-10-30']);
    expect(distributeStudyDates({ ...plan, count: 1 })).toEqual(['2026-10-19']);
  });
});
