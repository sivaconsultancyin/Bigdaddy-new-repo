import assert from 'node:assert/strict';
import { test } from 'node:test';
import { normalizeCricketFeedFormat } from './cricket-format';

test('normalizes provider League-Domestic labels to the supported LEAGUE format', () => {
  assert.equal(normalizeCricketFeedFormat('League-Domestic', 'Domestic'), 'LEAGUE');
  assert.equal(normalizeCricketFeedFormat('LEAGUE_DOMESTIC', 'Domestic'), 'LEAGUE');
});

test('preserves recognized T20, ODI, and Test formats', () => {
  assert.equal(normalizeCricketFeedFormat('T20', 'Big Bash League'), 'T20');
  assert.equal(normalizeCricketFeedFormat('One Day International', ''), 'ODI');
  assert.equal(normalizeCricketFeedFormat('Test Match', ''), 'TEST');
});

test('does not infer a format from an empty provider label', () => {
  assert.equal(normalizeCricketFeedFormat('', ''), null);
});
