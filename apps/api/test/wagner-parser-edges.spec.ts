import { extractDay, fetchWagnerDay, parseDay, parseServingTime } from '../src/integrations/dining/wagner';

// The dining-hall page embeds its menu as a JavaScript object. These cases cover the
// shapes the parser must survive without inventing a menu (ADR 023).
const page = (day: unknown) => `<script>window.Day = ${JSON.stringify(day)};</script>`;
const station = (label: string, items: unknown) => ({ station_label: label, items });

describe('Wagner serving times', () => {
  it.each([
    ['7:30-9:30am', { start: 450, end: 570 }],
    ['11:30-2:15PM', { start: 690, end: 855 }],
    ['11:30am – 2:15pm', { start: 690, end: 855 }],
    ['4:30-6:30', { start: 990, end: 1110 }],
    // Issue #256: an evening range without am/pm stays in the afternoon.
    ['5-7', { start: 1020, end: 1140 }],
    ['6:30-8', { start: 1110, end: 1200 }],
    ['9-10', { start: 540, end: 600 }],
    ['7:30-9:30', { start: 450, end: 570 }],
    ['12-1:30', { start: 720, end: 810 }],
    ['10:30-12:30 p.m.', { start: 630, end: 750 }],
  ])('reads %s', (label, expected) => {
    expect(parseServingTime(label)).toEqual(expected);
  });

  it.each(['13-14', '0-2pm', '7:75-9am', '9:00pm-8:00pm', 'Grill'])('rejects %s', label => {
    expect(parseServingTime(label)).toBeNull();
  });
});

describe('Wagner day extraction', () => {
  it('reads the object form as well as the window assignment, including braces inside strings', () => {
    expect(extractDay('<script>app({Day: {"date":"2026-10-16","meals":[],"note":"{not a brace}"}})</script>'))
      .toEqual({ date: '2026-10-16', meals: [], note: '{not a brace}' });
    expect(extractDay('<script>window.Day = {"date":"2026-10-16","q":"say \\"hi\\""};</script>')).toEqual({ date: '2026-10-16', q: 'say "hi"' });
  });

  it('gives up on an unterminated or malformed object', () => {
    expect(extractDay('<script>window.Day = {"date":"2026-10-16"')).toBeNull();
    expect(extractDay('<script>window.Day = {date: 2026};</script>')).toBeNull();
  });
});

describe('Wagner day parsing', () => {
  it('treats an empty meals list as an unpublished day', () => {
    expect(parseDay(page({ date: '2026-10-16', meals: [] }))).toEqual({ ok: true, date: '2026-10-16', published: false, meals: [] });
  });

  it.each([
    ['no date', { meals: {} }, 'menu data has no date'],
    ['meals that are not an object', { date: '2026-10-16', meals: 'soon' }, 'menu data has no meals object'],
    ['a meal without offerings', { date: '2026-10-16', meals: { lunch: { label: 'Lunch' } } }, 'meal lunch has no offerings'],
    ['an offering that is not an object', { date: '2026-10-16', meals: { lunch: { offerings: { grill: 5 } } } }, 'lunch/grill is not an object'],
    ['items that are not a list', { date: '2026-10-16', meals: { lunch: { offerings: { grill: station('Grill', 'burger') } } } }, 'lunch/grill items is not a list'],
  ])('fails safely on %s', (_label, day, error) => {
    expect(parseDay(page(day))).toEqual({ ok: false, error });
  });

  it('orders meals, skips unknown ones, names stations and keeps only plausible calories', () => {
    const day = parseDay(page({ date: '2026-10-16', meals: {
      dinner: { offerings: { grill: station('', [{ label: 'Burger', calories: '640' }]) } },
      brunch: { offerings: {} },
      breakfast: { label: '  Breakfast ', offerings: {
        time: station('7:30-9:30am', [{ label: '  Toast ', calories: 0 }, { label: '', calories: 100 }, null]),
        hot: station('Hot Line', [{ label: 'Oatmeal', calories: 9000 }, { label: 'Eggs', calories: 143.6 }]),
        empty: station('Salad Bar', null),
      } },
    } }), '2026-10-16');
    if (!day.ok) throw new Error(day.error);
    expect(day.published).toBe(true);
    expect(day.meals.map(meal => [meal.meal, meal.label, meal.start, meal.end])).toEqual([
      ['breakfast', 'Breakfast', 450, 570], ['dinner', 'dinner', null, null],
    ]);
    expect(day.meals[0].stations).toEqual([
      { label: 'Featured', items: [{ name: 'Toast', kcal: null }] },
      { label: 'Hot Line', items: [{ name: 'Oatmeal', kcal: null }, { name: 'Eggs', kcal: 144 }] },
      { label: 'Salad Bar', items: [] },
    ]);
    expect(day.meals[1].stations[0].label).toBe('grill');
  });

  it('marks a day with meals but no dishes as unpublished', () => {
    expect(parseDay(page({ date: '2026-10-16', meals: { lunch: { offerings: { grill: station('Grill', []) } } } })))
      .toMatchObject({ ok: true, published: false });
  });
});

describe('Wagner page download', () => {
  it('refuses a malformed date before calling the site', async () => {
    const fetcher = jest.fn() as unknown as typeof fetch;
    await expect(fetchWagnerDay('16/10/2026', fetcher)).rejects.toThrow('YYYY-MM-DD');
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('reports the status of a failed answer and returns the page text otherwise', async () => {
    await expect(fetchWagnerDay('2026-10-16', (async () => new Response('', { status: 502 })) as unknown as typeof fetch)).rejects.toThrow('502');
    await expect(fetchWagnerDay('2026-10-16', (async () => new Response('<html>menu</html>')) as unknown as typeof fetch)).resolves.toBe('<html>menu</html>');
  });
});
