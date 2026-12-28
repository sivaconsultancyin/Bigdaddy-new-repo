import assert from 'node:assert/strict';
import test from 'node:test';
import { createDeck, SUIT_COLORS } from '../../../../shared/src/utils/cards';
import {
  buildDeckForExpectedOutcome,
  generateTestFixture,
} from './andar-bahar.simulation';

test('metric fixture generator maps one-sided positive metrics to the requested outcomes', () => {
  assert.equal(generateTestFixture(10, 0), 'BAHAR');
  assert.equal(generateTestFixture(0, 10), 'ANDAR');
});

test('metric fixture generator selects the outcome associated with the smaller positive metric', () => {
  assert.equal(generateTestFixture(10, 20), 'ANDAR');
  assert.equal(generateTestFixture(20, 10), 'BAHAR');
});

test('equal metrics use the injectable random source', () => {
  assert.equal(generateTestFixture(10, 10, () => 0.1), 'ANDAR');
  assert.equal(generateTestFixture(10, 10, () => 0.9), 'BAHAR');
  assert.equal(generateTestFixture(0, 0, () => 0.1), 'ANDAR');
  assert.throws(() => generateTestFixture(5, 5, () => 1), /INVALID_TEST_FIXTURE_RANDOM_VALUE/);
});

test('metric fixture generator rejects non-finite and unsupported metrics', () => {
  assert.throws(() => generateTestFixture(Number.NaN, 1), /INVALID_TEST_FIXTURE_METRIC/);
  assert.throws(() => generateTestFixture(-1, 1), /UNSUPPORTED_TEST_FIXTURE_METRICS/);
});

for (const expectedOutcome of ['ANDAR', 'BAHAR'] as const) {
  test(`deterministic ${expectedOutcome} fixture is a unique 52-card deck with the joker first`, () => {
    const fixture = buildDeckForExpectedOutcome(expectedOutcome);
    const canonical = createDeck();

    assert.equal(fixture.deck.length, 52);
    assert.equal(new Set(fixture.deck.map((card) => `${card.suit}-${card.rank}`)).size, 52);
    assert.deepEqual([...fixture.deck].sort((a, b) =>
      a.suit.localeCompare(b.suit) || a.rank - b.rank,
    ), [...canonical].sort((a, b) =>
      a.suit.localeCompare(b.suit) || a.rank - b.rank,
    ));
    assert.deepEqual(fixture.deck[0], fixture.jokerCard);
    assert.equal(SUIT_COLORS[fixture.jokerCard.suit], 'black');
    assert.equal(fixture.firstSide, 'andar');
    assert.equal(fixture.deck[fixture.winningDeckIndex].rank, fixture.jokerCard.rank);
    assert.equal(fixture.winningDealIndex, expectedOutcome === 'ANDAR' ? 0 : 1);
    assert.equal(fixture.winningDeckIndex, fixture.winningDealIndex + 1);
  });
}

test('the first matching rank lands on the side specified by the fixture', () => {
  for (const expectedOutcome of ['ANDAR', 'BAHAR'] as const) {
    const fixture = buildDeckForExpectedOutcome(expectedOutcome);
    let side: 'andar' | 'bahar' = fixture.firstSide;
    let winner: 'andar' | 'bahar' | null = null;

    for (const card of fixture.deck.slice(1)) {
      if (card.rank === fixture.jokerCard.rank) {
        winner = side;
        break;
      }
      side = side === 'andar' ? 'bahar' : 'andar';
    }

    assert.equal(winner, expectedOutcome.toLowerCase());
  }
});

test('deck fixture builder rejects invalid outcomes', () => {
  assert.throws(
    () => buildDeckForExpectedOutcome('INVALID' as 'ANDAR'),
    /INVALID_EXPECTED_ANDAR_BAHAR_OUTCOME/,
  );
});
