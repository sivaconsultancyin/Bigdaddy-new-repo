import { randomUUID } from 'node:crypto';
import { postgresStore } from '../db/postgres';

/**
 * A game engine may run its timers on exactly one live instance. The fencing
 * token is monotonically increased by PostgreSQL whenever an expired lease is
 * acquired, so stale instances cannot submit durable bet/settlement writes.
 */
export class DurableGameWorker {
  private readonly workerId = randomUUID();
  private fencingToken: number | null = null;
  private heartbeat: NodeJS.Timeout | null = null;
  private started = false;

  constructor(
    private readonly gameId: string,
    private readonly onAcquired: (fencingToken: number) => void | Promise<void>,
    private readonly onLost: () => void
  ) {}

  public get id(): string {
    return this.workerId;
  }

  public get token(): number {
    if (this.fencingToken === null) throw new Error('GAME_WORKER_NOT_ACTIVE');
    return this.fencingToken;
  }

  public get isActive(): boolean {
    return this.fencingToken !== null;
  }

  public async start(): Promise<void> {
    if (this.started) return;
    this.started = true;
    await this.refreshLease();
    this.heartbeat = setInterval(() => {
      void this.refreshLease();
    }, 5000);
    this.heartbeat.unref?.();
  }

  private async refreshLease(): Promise<void> {
    try {
      const token = await postgresStore.acquireGameWorkerLease(this.gameId, this.workerId, 15);
      if (this.fencingToken === null && token !== null) {
        this.fencingToken = token;
        try {
          await this.onAcquired(token);
        } catch (error) {
          this.fencingToken = null;
          await postgresStore.releaseGameWorkerLease(this.gameId, this.workerId).catch(() => false);
          throw error;
        }
        return;
      }
      if (this.fencingToken !== null && token !== this.fencingToken) {
        this.fencingToken = null;
        this.onLost();
      }
    } catch (error) {
      if (this.fencingToken !== null) {
        this.fencingToken = null;
        this.onLost();
      }
      console.error(`Game worker lease refresh failed for ${this.gameId}:`, error instanceof Error ? error.message : String(error));
    }
  }

  public async stop(): Promise<void> {
    if (this.heartbeat) clearInterval(this.heartbeat);
    this.heartbeat = null;
    const heldLease = this.fencingToken !== null;
    this.fencingToken = null;
    if (heldLease) {
      await postgresStore.releaseGameWorkerLease(this.gameId, this.workerId).catch(() => false);
    }
    this.onLost();
    this.started = false;
  }
}
