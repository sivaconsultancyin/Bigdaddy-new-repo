import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cricketFormatOversLimit, normalizeCricketFeedFormat } from './cricket-format';

test('normalizes provider League-Domestic labels to the supported LEAGUE format', () => {
  assert.equal(normalizeCricketFeedFormat('League-Domestic', 'Domestic'), 'LEAGUE');
  assert.equal(normalizeCricketFeedFormat('LEAGUE_DOMESTIC', 'Domestic'), 'LEAGUE');
});

test('preserves recognized T20, ODI, and Test formats', () => {
  assert.equal(normalizeCricketFeedFormat('T20', 'Big Bash League'), 'T20');
  assert.equal(normalizeCricketFeedFormat('One Day International', ''), 'ODI');
  assert.equal(normalizeCricketFeedFormat('Test Match', ''), 'TEST');
});

test('recognizes softball independently of cricket formats', () => {
  assert.equal(normalizeCricketFeedFormat('Softball', ''), 'SOFTBALL');
  assert.equal(normalizeCricketFeedFormat('T20', 'Softball League'), 'SOFTBALL');
  assert.equal(cricketFormatOversLimit('Softball', ''), 0);
});

test('does not infer a format from an empty provider label', () => {
  assert.equal(normalizeCricketFeedFormat('', ''), null);
});


test('does not assume generic domestic league fixtures are T20', () => {
  assert.equal(normalizeCricketFeedFormat('League-Domestic', 'Domestic'), 'LEAGUE');
  assert.equal(cricketFormatOversLimit('League-Domestic', 'Domestic'), 0);
});

test('uses explicit domestic competition metadata to identify match length', () => {
  assert.equal(normalizeCricketFeedFormat('League-Domestic', 'Vijay Hazare Trophy'), 'ODI');
  assert.equal(cricketFormatOversLimit('League-Domestic', 'Vijay Hazare Trophy'), 50);
  assert.equal(normalizeCricketFeedFormat('League-Domestic', 'Syed Mushtaq Ali Trophy'), 'T20');
  assert.equal(cricketFormatOversLimit('League-Domestic', 'Syed Mushtaq Ali Trophy'), 20);
  assert.equal(normalizeCricketFeedFormat('League-Domestic', 'Ranji Trophy'), 'TEST');
  assert.equal(cricketFormatOversLimit('League-Domestic', 'Ranji Trophy'), 0);
});
