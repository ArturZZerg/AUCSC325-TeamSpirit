import { composeDish, dishKey, dishName, estimateDish } from '../src/integrations/dining/dining-dishes';

// The macro split of a dining-hall dish comes from its name (ADR 023). Each row is
// one rule of the composer: what the dish is made of, in what shares, and whether
// the student sees it as meat, a mixed plate or a side.
const shape = (name: string) => {
  const { parts, kind } = composeDish(name);
  return { kind, parts: parts.map(part => `${part.ref} ${Math.round(part.share * 100)}%${part.role === 'meat' ? ' meat' : ''}`) };
};

describe('dining dish composition', () => {
  it.each([
    ['Pepperoni Pizza', 'mixed', ['pizza 80%', 'pork_sausage 20% meat']],
    ['Pepperoni Mozzarella Pizza', 'mixed', ['pizza 80%', 'pork_sausage 10% meat', 'mozzarella 10%']],
    ['Mozzarella Pizza', 'side', ['pizza 80%', 'mozzarella 20%']],
    ['Cheese Pizza', 'side', ['pizza 100%']],
    ['Chicken Rice Bowl with Black Beans', 'mixed', ['chicken_thigh 35% meat', 'rice 40%', 'black_beans 25%']],
    ['Ham and Swiss Sandwich', 'mixed', ['ham 40% meat', 'bread 45%', 'swiss 15%']],
    ['Chicken Caesar Wrap', 'mixed', ['chicken_thigh 40% meat', 'tortilla 55%', 'lettuce 10%']],
    ['Beef and Bean Chili', 'mixed', ['beef_ground 35% meat', 'chickpeas 65%']],
    ['Battered Cod', 'meat', ['fish 75% meat', 'bread 15%', 'oil 10%']],
    // "Breaded" also names bread, so it reads as fish on bread rather than fried fish.
    ['Breaded Fish', 'mixed', ['fish 40% meat', 'bread 65%']],
    ['Beef Stew', 'meat', ['beef_ground 65% meat', 'marinara 35%']],
    ['Chicken Mushroom Marsala', 'meat', ['chicken_thigh 65% meat', 'mushrooms 35%']],
    ['Grilled Chicken with Broccoli', 'meat', ['chicken_thigh 85% meat', 'vegetables 15%']],
    ['Roast Turkey', 'meat', ['turkey 100% meat']],
  ])('%s is %s', (name, kind, parts) => {
    expect(shape(name)).toEqual({ kind, parts });
  });

  it.each([
    ['Crispy Tofu', ['tofu 65%', 'bread 20%', 'oil 15%']],
    ['Scrambled Eggs on Toast', ['egg 30%', 'bread 70%']],
    ['Spinach Omelette', ['egg 25%', 'spinach 70%', 'oil 5%']],
    ['Paneer Tikka Masala', ['mozzarella 50%', 'peppers 40%', 'oil 10%']],
    ['Hard Boiled Eggs', ['egg_boiled 100%']],
    ['Rice and Beans', ['rice 70%', 'chickpeas 30%']],
    ['Vegetable Fried Rice', ['rice 85%', 'vegetables 15%']],
    ['Steamed Rice', ['rice 100%']],
    ['Roasted Chickpeas', ['chickpeas 92%', 'oil 8%']],
    ['Black Bean Medley', ['black_beans 100%']],
    ['Garden Salad', ['lettuce 85%', 'ranch 15%']],
    ['Sauteed Mushrooms', ['mushrooms 95%', 'oil 5%']],
    ['Steamed Carrots', ['vegetables 100%']],
  ])('%s is a side without meat', (name, parts) => {
    expect(shape(name)).toEqual({ kind: 'side', parts });
  });

  it.each([
    ['Jam', 'sweet', ['jam 50%', 'honey 50%']],
    ['Peanut Butter', 'other', ['peanut_butter 100%']],
    ['Chicken Noodle Soup', 'side', ['soup_cream 100%']],
    ['Deli Sandwich', 'mixed', ['bread 45%', 'turkey_deli 35% meat', 'cheddar 10%', 'lettuce 10%']],
  ])('%s matches a whole-dish rule before its ingredients', (name, kind, parts) => {
    expect(shape(name)).toEqual({ kind, parts });
  });

  it('leaves an unknown dish without parts', () => {
    expect(composeDish('Chef’s Special')).toEqual({ parts: [], kind: 'other' });
  });
});

describe('dining dish estimates without site calories', () => {
  it('uses a generic plate of 100 g for an unknown dish', () => {
    const estimate = estimateDish('Chef’s Special', null);
    expect(estimate.serving).toEqual({ grams: 100, nutrients: { kcal: 180, protein: 9, fat: 7, carbs: 20.3, fiber: 1.5 } });
    expect(estimate.meat).toEqual({ grams: 0, nutrients: { kcal: 0, protein: 0, fat: 0, carbs: 0, fiber: 0 } });
    expect(estimate.kind).toBe('other');
  });

  it('treats zero site calories as missing and falls back to a typical portion', () => {
    expect(estimateDish('Garden Salad', 0).serving.grams).toBe(150);
    expect(estimateDish('Roast Turkey', 0).serving.grams).toBe(120);
  });

  it('matches the site calories and splits them between meat and the rest', () => {
    const estimate = estimateDish('Grilled Chicken with Broccoli', 300);
    expect(estimate.serving.nutrients.kcal).toBe(300);
    expect(estimate.meat.grams + estimate.rest.grams).toBeCloseTo(estimate.serving.grams, -1);
    expect(estimate.meat.nutrients.kcal).toBeGreaterThan(estimate.rest.nutrients.kcal);
  });
});

describe('dining dish names', () => {
  it('names pizza-station toppings, but not other stations', () => {
    expect(dishName('Cheese', 'Pizza Station')).toBe('Cheese Pizza');
    expect(dishName('Cheese Pizza', 'Pizza Station')).toBe('Cheese Pizza');
    expect(dishName('Cheese', 'Grill')).toBe('Cheese');
  });

  it('keys dishes by meaningful words, singular, and never empty', () => {
    expect(dishKey('Berries & Potatoes')).toBe('berry potato');
    expect(dishKey('The Glass of Swiss')).toBe('glass swiss');
    expect(dishKey('& the')).toBe('dish');
  });
});
