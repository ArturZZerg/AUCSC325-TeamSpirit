import { readFileSync } from 'node:fs';
import path from 'node:path';
import { DiningSyncService, diningEnabled, diningPolicy } from '../src/integrations/dining/dining-sync.service';
import { PrismaService } from '../src/prisma.service';

interface Day { date: string; published: boolean; meals: unknown; error: string | null; fetchedAt: Date }
const page = (name: string) => readFileSync(path.join(__dirname, 'fixtures/wagner', name), 'utf8');

function fakePrisma(seed: Day[] = []) {
  const days = new Map(seed.map(day => [day.date, { ...day }]));
  const diningMenuDay = {
    findUnique: jest.fn(async ({ where }: { where: { date: string } }) => days.get(where.date) ?? null),
    create: jest.fn(async ({ data }: { data: Day }) => { days.set(data.date, { ...data }); return data; }),
    update: jest.fn(async ({ where, data }: { where: { date: string }; data: Partial<Day> }) => {
      const next = { ...days.get(where.date)!, ...data }; days.set(where.date, next); return next;
    }),
    upsert: jest.fn(async ({ where, create, update }: { where: { date: string }; create: Day; update: Partial<Day> }) => {
      const next = days.has(where.date) ? { ...days.get(where.date)!, ...update } : { ...create };
      days.set(where.date, next); return next;
    }),
  };
  return { days, prisma: { diningMenuDay } as unknown as PrismaService, diningMenuDay };
}

/** Serves the saved menu pages by date; any other date answers with the status given. */
function menuSite(pages: Record<string, string>, otherStatus = 503) {
  return jest.fn(async (url: string | URL | Request) => {
    const date = new URL(String(url)).searchParams.get('date')!;
    const html = pages[date];
    return html === undefined ? new Response('down', { status: otherStatus }) : new Response(html, { status: 200 });
  }) as unknown as typeof fetch & jest.Mock;
}

const noon = new Date('2026-10-16T18:00:00Z');
const published = page('menu-2026-10-16.html');

describe('dining menu refresh', () => {
  const gap = diningPolicy.gapMs;
  beforeAll(() => { diningPolicy.gapMs = 0; });
  afterAll(() => { diningPolicy.gapMs = gap; });

  it('stores a published day with its meals and clears any old error', async () => {
    const { days, prisma } = fakePrisma([{ date: '2026-10-16', published: false, meals: [], error: 'old', fetchedAt: new Date(0) }]);
    await expect(new DiningSyncService(prisma).refresh('2026-10-16', noon, menuSite({ '2026-10-16': published }))).resolves.toBe(true);
    const day = days.get('2026-10-16')!;
    expect(day).toMatchObject({ published: true, error: null, fetchedAt: noon });
    expect((day.meals as { meal: string }[]).map(meal => meal.meal)).toEqual(['breakfast', 'lunch', 'dinner']);
  });

  it('records a failed read as an unpublished day the first time', async () => {
    const { days, prisma } = fakePrisma();
    await expect(new DiningSyncService(prisma).refresh('2026-10-17', noon, menuSite({}, 500))).resolves.toBe(false);
    expect(days.get('2026-10-17')).toMatchObject({ published: false, meals: [], error: 'menu site answered 500', fetchedAt: noon });
  });

  it('never replaces a published menu with a failed read, but keeps the error to show', async () => {
    const meals = [{ meal: 'lunch' }];
    const { days, prisma } = fakePrisma([{ date: '2026-10-16', published: true, meals, error: null, fetchedAt: new Date(0) }]);
    await new DiningSyncService(prisma).refresh('2026-10-16', noon, jest.fn(async () => { throw new Error('socket hang up'); }) as unknown as typeof fetch);
    expect(days.get('2026-10-16')).toMatchObject({ published: true, meals, error: 'socket hang up', fetchedAt: new Date(0) });
  });

  it('keeps a published menu when the site later shows the day as unpublished', async () => {
    const meals = [{ meal: 'dinner' }];
    const { days, prisma } = fakePrisma([{ date: '2026-10-20', published: true, meals, error: 'x', fetchedAt: new Date(0) }]);
    const site = menuSite({ '2026-10-20': page('menu-2026-10-20-unpublished.html') });
    await expect(new DiningSyncService(prisma).refresh('2026-10-20', noon, site)).resolves.toBe(true);
    expect(days.get('2026-10-20')).toMatchObject({ published: true, meals, error: null, fetchedAt: noon });
  });

  it('turns a non-Error failure into a generic message', async () => {
    const { days, prisma } = fakePrisma();
    await new DiningSyncService(prisma).refresh('2026-10-16', noon, jest.fn(async () => { throw 'boom'; }) as unknown as typeof fetch);
    expect(days.get('2026-10-16')?.error).toBe('menu site unavailable');
  });

  it('reads today, then stops at the first later day that is not published', async () => {
    const { days, prisma } = fakePrisma();
    const site = menuSite({ '2026-10-16': published });
    await expect(new DiningSyncService(prisma).runOnce(noon, site)).resolves.toBe(2);
    expect(site).toHaveBeenCalledTimes(2);
    expect([...days.keys()]).toEqual(['2026-10-16', '2026-10-17']);
  });

  it('skips fresh days and does not look past a recently checked unpublished day', async () => {
    const recent = new Date(noon.getTime() - 60_000);
    const { prisma } = fakePrisma([
      { date: '2026-10-16', published: true, meals: [], error: null, fetchedAt: recent },
      { date: '2026-10-17', published: false, meals: [], error: null, fetchedAt: recent },
    ]);
    const site = menuSite({});
    await expect(new DiningSyncService(prisma).runOnce(noon, site)).resolves.toBe(0);
    expect(site).not.toHaveBeenCalled();
  });

  it('re-reads today after two hours but later published days only after twelve', async () => {
    const threeHoursAgo = new Date(noon.getTime() - 3 * 3600_000);
    const { prisma } = fakePrisma(['2026-10-16', '2026-10-17', '2026-10-18', '2026-10-19']
      .map(date => ({ date, published: true, meals: [], error: null, fetchedAt: threeHoursAgo })));
    const site = menuSite({ '2026-10-16': published });
    await expect(new DiningSyncService(prisma).runOnce(noon, site)).resolves.toBe(1);
    expect(String(site.mock.calls[0][0])).toContain('date=2026-10-16');
  });

  it('shares one run between overlapping callers', async () => {
    const { prisma } = fakePrisma();
    const service = new DiningSyncService(prisma);
    const site = menuSite({ '2026-10-16': published });
    const [first, second] = [service.runOnce(noon, site), service.runOnce(noon, site)];
    expect(second).toBe(first);
    await first;
  });

  it('stops scheduling once the module is destroyed', async () => {
    const { prisma } = fakePrisma();
    const service = new DiningSyncService(prisma);
    service.onApplicationBootstrap();
    await expect(service.onModuleDestroy()).resolves.toBeUndefined();
    await expect(service.runOnce(noon, menuSite({}))).resolves.toBe(0);
  });
});

describe('dining sync switch', () => {
  it.each([
    [{ DINING_SYNC: 'on' }, true],
    [{ NODE_ENV: 'production' }, true],
    [{ NODE_ENV: 'production', DINING_SYNC: 'off' }, false],
    [{ NODE_ENV: 'development' }, false],
  ])('%j → %s', (env, enabled) => {
    expect(diningEnabled(env as NodeJS.ProcessEnv)).toBe(enabled);
  });
});
