import { describe, expect, it } from 'vitest';
import { audienceKey, dealOpenTo } from './dealAudience.js';

describe('deal audiences (contract deals D1)', () => {
  it('keys tell a public deal, an allies deal and a named deal apart; named lists ignore order', () => {
    expect(audienceKey({})).toBe('all');
    expect(audienceKey({ audience: 'allies' })).toBe('allies');
    expect(audienceKey({ audience: 'pilots', pilots: ['b', 'a'] })).toBe(audienceKey({ audience: 'pilots', pilots: ['a', 'b'] }));
  });

  it('who a deal is open to', () => {
    expect(dealOpenTo({}, 'neutral', 'x')).toBe(true);
    expect(dealOpenTo({}, 'hostile', 'x')).toBe(false);
    expect(dealOpenTo({}, 'self', 'x')).toBe(false);
    expect(dealOpenTo({ audience: 'allies' }, 'allied', 'x')).toBe(true);
    expect(dealOpenTo({ audience: 'allies' }, 'neutral', 'x')).toBe(false);
    expect(dealOpenTo({ audience: 'pilots', pilots: ['x'] }, 'neutral', 'x')).toBe(true);
    expect(dealOpenTo({ audience: 'pilots', pilots: ['x'] }, 'neutral', 'y')).toBe(false);
    expect(dealOpenTo({ audience: 'pilots', pilots: ['x'] }, 'hostile', 'x')).toBe(false);
  });
});
