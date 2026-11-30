import {
  copyMealSchema, focusHistoryQuerySchema, focusHistorySchema, focusSessionSchema, saveFocusSessionSchema,
  saveFoodEntrySchema, updateFoodEntrySchema,
} from '../src';

const id = '72000000-0000-4000-8000-000000000001';
const block = {
  taskId: null, title: 'Read chapter 4', startedAt: '2025-03-09T08:00:00Z', endedAt: '2025-03-09T08:30:00Z',
  plannedMinutes: 25, focusedSeconds: 1500, outcome: 'completed' as const,
};

describe('focus sessions', () => {
  it('accepts a completed block that ran exactly as planned, with pauses outside the focused time', () => {
    expect(saveFocusSessionSchema.parse({ ...block, requestKey: 'focus-key-1' }).focusedSeconds).toBe(1500);
    expect(focusSessionSchema.parse({ ...block, id, createdAt: block.endedAt }).id).toBe(id);
  });

  it('accepts an interrupted block shorter than planned', () => {
    expect(saveFocusSessionSchema.safeParse({ ...block, outcome: 'interrupted', focusedSeconds: 600, requestKey: 'focus-key-1' }).success).toBe(true);
  });

  it.each([
    ['completed but shorter than planned', { focusedSeconds: 1499 }],
    ['more focus than the elapsed wall time', { endedAt: '2025-03-09T08:20:00Z' }],
    ['more focus than the planned block', { outcome: 'interrupted', focusedSeconds: 1501, endedAt: '2025-03-09T09:00:00Z' }],
    ['an end before the start', { endedAt: '2025-03-09T07:59:00Z' }],
  ])('rejects %s', (_label, change) => {
    expect(saveFocusSessionSchema.safeParse({ ...block, ...change, requestKey: 'focus-key-1' }).success).toBe(false);
    expect(focusSessionSchema.safeParse({ ...block, ...change, id, createdAt: block.endedAt }).success).toBe(false);
  });

  it('rejects unknown fields and a short request key on save', () => {
    expect(saveFocusSessionSchema.safeParse({ ...block, requestKey: 'short' }).success).toBe(false);
    expect(saveFocusSessionSchema.safeParse({ ...block, requestKey: 'focus-key-1', userId: id }).success).toBe(false);
  });

  it.each([
    [{ from: '2025-03-01', through: '2025-03-01' }, true],
    [{ from: '2025-03-01', through: '2025-03-31' }, true],
    [{ from: '2025-03-01', through: '2025-04-01' }, false],
    [{ from: '2025-03-02', through: '2025-03-01' }, false],
  ])('limits history windows to 31 calendar days: %j', (range, ok) => {
    expect(focusHistoryQuerySchema.safeParse(range).success).toBe(ok);
  });

  it('accepts a history with sessions', () => {
    const history = { accountId: id, timeZone: 'America/Edmonton', from: '2025-03-01', through: '2025-03-31',
      capturedAt: '2025-04-01T00:00:00Z', sessions: [{ ...block, id, createdAt: block.endedAt }] };
    expect(focusHistorySchema.parse(history).sessions).toHaveLength(1);
  });
});

describe('food diary edits', () => {
  it('accepts a meal move alone, or a new amount sent with its nutrients', () => {
    expect(updateFoodEntrySchema.safeParse({ meal: 'lunch' }).success).toBe(true);
    expect(updateFoodEntrySchema.safeParse({ grams: 150, nutrients: { kcal: 200, protein: 10, fat: 5, carbs: 30, fiber: 2 } }).success).toBe(true);
  });

  it.each([
    ['no change at all', {}],
    ['an amount without nutrients', { grams: 150 }],
    ['nutrients without an amount', { meal: 'dinner', nutrients: { kcal: 1, protein: 0, fat: 0, carbs: 0, fiber: 0 } }],
    ['zero grams', { grams: 0, nutrients: { kcal: 0, protein: 0, fat: 0, carbs: 0, fiber: 0 } }],
  ])('rejects %s', (_label, change) => {
    expect(updateFoodEntrySchema.safeParse(change).success).toBe(false);
  });

  it('validates new diary lines and meal copies', () => {
    const entry = { date: '2025-03-09', meal: 'snack', name: 'Apple', grams: 180, sourceRef: null, source: 'quick',
      nutrients: { kcal: 94, protein: 0.5, fat: 0.3, carbs: 25, fiber: 4.3 }, requestKey: 'entry-key-1' };
    expect(saveFoodEntrySchema.safeParse(entry).success).toBe(true);
    expect(saveFoodEntrySchema.safeParse({ ...entry, nutrients: { ...entry.nutrients, kcal: 20001 } }).success).toBe(false);
    expect(copyMealSchema.safeParse({ fromDate: '2025-03-08', fromMeal: 'lunch', toDate: '2025-03-09', toMeal: 'dinner' }).success).toBe(true);
    expect(copyMealSchema.safeParse({ fromDate: '2025-03-08', fromMeal: 'brunch', toDate: '2025-03-09', toMeal: 'dinner' }).success).toBe(false);
  });
});
