import { describe, expect, test } from '@jest/globals';
import { matchesSearch, timeAgo } from '../src/shared/search';

test('finds every word typed, in any order and in any of the texts', () => {
  const texts = ['Create an order', 'POST', '/orders/{orderId}'] as const;
  for (const query of ['', '  ', 'ORDER', 'order post', '/orders create'])
    expect(matchesSearch(query, ...texts)).toBe(true);
  expect(matchesSearch('order delete', ...texts)).toBe(false);
  expect(matchesSearch('note', 'Name', undefined)).toBe(false);
});

describe('timeAgo', () => {
  const now = Date.parse('2026-12-13T12:00:00.000Z');
  test.each([
    [5_000, 'just now'],
    [-5_000, 'just now'],
    [90_000, '1 min ago'],
    [3_600_000, '1 hour ago'],
    [5 * 3_600_000, '5 hours ago'],
    [86_400_000, '1 day ago'],
    [20 * 86_400_000, '20 days ago'],
  ])('%i ms back is %s', (ms, text) => {
    expect(timeAgo(new Date(now - ms).toISOString(), now)).toBe(text);
  });
});
