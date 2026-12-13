import { normalizeCricketSourceScore, type NormalizedCricketSourceScore } from './source-normalizer';

export type CricketSourceRuntimeConfig = {
  enabled: boolean;
  permissionApproved: boolean;
  sourceUrl: string;
  pollIntervalSeconds: number;
};

export type CricketSourceMatchMapping = {
  matchId: string;
  sourceMatchId: string;
  enabled: boolean;
};

export interface CricketWebsiteAdapter {
  sourceName: string;
  supports(sourceUrl: string): boolean;
  readScore(input: { sourceUrl: string; sourceMatchId: string }): Promise<unknown>;
}

export type CricketSourcePollResult = {
  status: 'disabled' | 'permission_required' | 'adapter_unavailable' | 'completed';
  imported: number;
  failed: number;
  skipped: number;
};

export type PersistCricketSourceSnapshot = (input: {
  matchId: string;
  sourceName: string;
  snapshot: NormalizedCricketSourceScore;
}) => Promise<void>;

/**
 * One poll pass. This is deliberately dependency-injected: no website adapter
 * is registered and no polling is started until a source is explicitly approved.
 */
export async function pollCricketSourceOnce(
  config: CricketSourceRuntimeConfig,
  mappings: CricketSourceMatchMapping[],
  adapter: CricketWebsiteAdapter | null,
  persist: PersistCricketSourceSnapshot,
): Promise<CricketSourcePollResult> {
  if (!config.enabled) return { status: 'disabled', imported: 0, failed: 0, skipped: mappings.length };
  if (!config.permissionApproved) return { status: 'permission_required', imported: 0, failed: 0, skipped: mappings.length };
  if (!adapter || !adapter.supports(config.sourceUrl)) {
    return { status: 'adapter_unavailable', imported: 0, failed: 0, skipped: mappings.length };
  }

  let imported = 0;
  let failed = 0;
  let skipped = 0;
  for (const mapping of mappings) {
    if (!mapping.enabled) { skipped += 1; continue; }
    try {
      const raw = await adapter.readScore({
        sourceUrl: config.sourceUrl,
        sourceMatchId: mapping.sourceMatchId,
      });
      const snapshot = normalizeCricketSourceScore(raw);
      if (snapshot.sourceMatchId !== mapping.sourceMatchId) {
        throw new Error('CRICKET_SOURCE_MATCH_ID_MISMATCH');
      }
      await persist({ matchId: mapping.matchId, sourceName: adapter.sourceName, snapshot });
      imported += 1;
    } catch {
      failed += 1;
    }
  }
  return { status: 'completed', imported, failed, skipped };
}

export function createCricketSourcePollingWorker(
  run: () => Promise<CricketSourcePollResult>,
  intervalSeconds: number,
) {
  if (!Number.isInteger(intervalSeconds) || intervalSeconds < 5 || intervalSeconds > 300) {
    throw new Error('INVALID_CRICKET_SOURCE_POLL_INTERVAL');
  }
  let running = false;
  let stopped = false;
  let timer: ReturnType<typeof setInterval> | null = null;

  const tick = async () => {
    if (running || stopped) return;
    running = true;
    try { await run(); } finally { running = false; }
  };

  return {
    start() {
      if (timer || stopped) return;
      timer = setInterval(() => { void tick(); }, intervalSeconds * 1000);
      timer.unref?.();
    },
    async pollNow() { await tick(); },
    stop() {
      stopped = true;
      if (timer) clearInterval(timer);
      timer = null;
    },
    get isRunning() { return running; },
  };
}
