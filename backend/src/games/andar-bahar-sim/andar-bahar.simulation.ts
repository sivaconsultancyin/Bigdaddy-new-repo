import {
  Card,
  createDeck,
  SUIT_COLORS,
} from '../../../../shared/src/utils/cards';

export type AndarBaharTestOutcome = 'ANDAR' | 'BAHAR';

export interface AndarBaharDeckFixture {
  /** Complete, deterministic 52-card deck; index 0 is the joker. */
  deck: Card[];
  jokerCard: Card;
  firstSide: 'andar' | 'bahar';
  expectedOutcome: AndarBaharTestOutcome;
  /** Zero-based index in the cards dealt after the joker. */
  winningDealIndex: number;
  /** Zero-based index in the complete deck, including the joker. */
  winningDeckIndex: number;
  winningCard: Card;
}

/**
 * Converts synthetic test metrics into an expected QA outcome.
 * The optional random source makes equal-metric cases reproducible in tests.
 */
export function generateTestFixture(
  metricA: number,
  metricB: number,
  random: () => number = Math.random,
): AndarBaharTestOutcome {
  if (!Number.isFinite(metricA) || !Number.isFinite(metricB)) {
    throw new Error('INVALID_TEST_FIXTURE_METRIC');
  }

  if (metricA > 0 && metricB === 0) return 'BAHAR';
  if (metricB > 0 && metricA === 0) return 'ANDAR';

  if (metricA > 0 && metricB > 0) {
    if (metricA < metricB) return 'ANDAR';
    if (metricB < metricA) return 'BAHAR';
  }

  if (metricA === metricB) {
    const sample = random();
    if (!Number.isFinite(sample) || sample < 0 || sample >= 1) {
      throw new Error('INVALID_TEST_FIXTURE_RANDOM_VALUE');
    }
    return sample < 0.5 ? 'ANDAR' : 'BAHAR';
  }

  // Inputs not covered by the requested positive/equal cases are rejected
  // instead of silently manufacturing an expected result.
  throw new Error('UNSUPPORTED_TEST_FIXTURE_METRICS');
}

/**
 * Builds a deterministic fixture deck for unit tests only.
 *
 * It uses a black joker, so the existing rule starts dealing on ANDAR.
 * The first remaining card matching the joker rank is placed at deal index
 * 0 for ANDAR or deal index 1 for BAHAR. No production shuffle or game engine
 * is imported or modified by this QA helper.
 */
export function buildDeckForExpectedOutcome(
  expectedOutcome: AndarBaharTestOutcome,
): AndarBaharDeckFixture {
  if (expectedOutcome !== 'ANDAR' && expectedOutcome !== 'BAHAR') {
    throw new Error('INVALID_EXPECTED_ANDAR_BAHAR_OUTCOME');
  }

  const jokerCard: Card = { suit: 'S', rank: 2 };
  const firstSide = SUIT_COLORS[jokerCard.suit] === 'black' ? 'andar' : 'bahar';
  const winningDealIndex = expectedOutcome === 'ANDAR' ? 0 : 1;

  const remaining = createDeck().filter(
    (card) => !(card.suit === jokerCard.suit && card.rank === jokerCard.rank),
  );
  const matchingCardIndex = remaining.findIndex((card) => card.rank === jokerCard.rank);
  if (matchingCardIndex < 0) {
    throw new Error('TEST_FIXTURE_JOKER_RANK_CARD_MISSING');
  }

  const [winningCard] = remaining.splice(matchingCardIndex, 1);
  remaining.splice(winningDealIndex, 0, winningCard);

  const deck = [jokerCard, ...remaining];
  if (deck.length !== 52) {
    throw new Error('INVALID_TEST_FIXTURE_DECK_SIZE');
  }

  return {
    deck,
    jokerCard,
    firstSide,
    expectedOutcome,
    winningDealIndex,
    winningDeckIndex: winningDealIndex + 1,
    winningCard,
  };
}
