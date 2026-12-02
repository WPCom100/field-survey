/**
 * Client sync engine (T11, PLAN §3.2 "Pull" / "Push", D86).
 *
 * One cycle per project: push the outbox in `client_ts` order in batches of at most 500 ops
 * (a `group_id` is never split across batches), sending `since` = the pull cursor as of the
 * push (D84); acknowledge every result; apply the server ops the push caused; then pull every
 * page since the cursor, materialising other installs' ops, recording reviewed ones and
 * marking local pending ops the server will review ("will be reviewed").
 *
 * A project the iPad learned from `GET /projects` but has no row for yet is pulled too
 * (`rememberProjects`, T41): its first pull materialises the project row itself.
 *
 * Nothing here ever blocks an edit: `Store.apply` is independent of the engine, and with no
 * transport (no server/token yet) a cycle simply reports `no_token`. Failures back off
 * exponentially (5 s … 5 min); a foreground `requestSync()` resets the backoff and tries at
 * once. The engine is runtime-neutral: timers and the transport are injected.
 */

import { LIBRARY_STREAM } from './library-stream';
import type { Op, StoredOp } from './op';
import type { PushAck, RemoteResult, Store } from './store';

// ------------------------------------------------------------------ transport

export interface PushBody {
  project_id: string;
  since: number | null;
  ops: Op[];
}

export interface PushResponse {
  results: PushAck[];
  server_ops: Op[];
  server_seq: number;
}

export interface PullResponse {
  ops: Op[];
  server_seq: number;
  has_more: boolean;
}

/** `POST /ops` and `GET /ops` (server/docs/sync.md). Throws `TransportError`. */
export interface SyncTransport {
  push(body: PushBody): Promise<PushResponse>;
  pull(projectId: string, since: number, limit: number): Promise<PullResponse>;
  /**
   * Reachability probe (`GET /health`), used when a cycle has no project to push or pull: an
   * iPad with no project yet must still learn it is offline (T25 iPad round, 2026-10-11).
   * Rejects with a `TransportError` like the other calls. Optional for test doubles.
   */
  ping?(): Promise<void>;
}

export type TransportFailure =
  /** No connection: offline, DNS, timeout. Retried silently. */
  | 'network'
  /** 401: wrong or missing token. */
  | 'auth'
  /** 409/422/4xx: the server refused the batch; retrying the same data will not help. */
  | 'rejected'
  /** 5xx or anything else. */
  | 'server';

export class TransportError extends Error {
  constructor(
    readonly failure: TransportFailure,
    message: string,
    readonly status?: number,
    readonly detail?: unknown,
  ) {
    super(message);
    this.name = 'TransportError';
  }
}

// --------------------------------------------------------------------- status

export type SyncState =
  /** Nothing in flight; last cycle succeeded (or nothing has run yet). */
  | 'idle'
  | 'syncing'
  /** The last cycle could not reach the server; retrying with backoff. */
  | 'offline'
  /** The server answered with an error (see `lastError`); retrying with backoff. */
  | 'error'
  /** No server or token configured: edits are kept locally until there is one. */
  | 'no_token';

export interface SyncStatus {
  state: SyncState;
  /** Ops waiting in the outbox, all projects (quarantined ones included: they are unsynced). */
  pendingOps: number;
  /** Outbox ops the server refused (409/422) and parked until Retry (T75, D145). */
  quarantinedOps: number;
  /** Local pending ops the server will put in review once pushed. */
  willReview: number;
  /** End of the last fully successful cycle (ISO 8601). */
  lastSyncAt: string | null;
  /** Pull cursor per project (`last_server_seq:<project_id>`). */
  lastServerSeq: Record<string, number>;
  lastError: string | null;
  /** What kind of failure the last failed cycle was (`auth`: a sign-in is needed, T04); null after a success. */
  lastFailure: TransportFailure | null;
  /** Consecutive failed cycles. */
  failures: number;
  /** Earliest time the next automatic attempt will run (ISO 8601), null when none is due. */
  nextAttemptAt: string | null;
  /** What the last completed cycle cost (T131); null until one has run. */
  lastCycle: CycleTiming | null;
}

/** One cycle's timing, for the Sync screen's line and the `synced` log event (T131). */
export interface CycleTiming {
  /** End of the cycle (ISO 8601). */
  at: string;
  /** Whole cycle, every project, including the status refresh. */
  ms: number;
  /** Time in `POST /ops` calls and the acknowledgements they bring. */
  pushMs: number;
  /** Time in `GET /ops` calls (network only; the apply is separate). */
  pullMs: number;
  /** Time applying pulled ops to the store. */
  applyMs: number;
  pushed: number;
  pulled: number;
  projects: number;
  /** The cycle failed (`SyncReport.outcome` `failed`); the counts are what got through. */
  failed: boolean;
}

/** A local pending op the server will review (PLAN §3.2 pull: "will be reviewed"). */
export interface ReviewMark {
  op_id: string;
  entity_kind: string;
  entity_id: string;
  field: string | null;
  /** Why: a pulled op on the same field, or the push result said so. */
  source: 'pull' | 'push';
}

export interface SyncReport {
  /** `ran`: a cycle completed; `skipped`: backoff not elapsed or already running. */
  outcome: 'ran' | 'skipped' | 'failed' | 'no_token';
  pushed: number;
  pulled: number;
  /** Projects synced. */
  projects: string[];
  error?: string;
}

// -------------------------------------------------------------------- options

export type SyncLog = (
  level: 'info' | 'warn' | 'error',
  event: string,
  data?: Record<string, unknown>,
) => void;

export interface SyncEngineOptions {
  /** Projects to pull; default: local `project` rows plus anything in the outbox. */
  projects?: () => Promise<string[]>;
  /** Also sync the app library's stream (`LIBRARY_STREAM`, D184) with the default projects. */
  library?: boolean;
  /** Ops per push, ≤ 500 (PLAN §3.2). */
  batchSize?: number;
  /** Ops per pull page, ≤ 500. */
  pullLimit?: number;
  /**
   * Ops applied per store transaction when a pulled page is materialised (T131); default 100.
   * The iPad has one SQLite connection, so a screen's query waits for the transaction in
   * progress: a 500-op page in one transaction held it for a second. The cursor still moves
   * once per page, after the last chunk; a chunk re-applied after a crash is a duplicate.
   */
  applyChunk?: number;
  /** Periodic sync interval while started. */
  intervalMs?: number;
  /** First retry delay after a failure; doubles each time up to `maxBackoffMs`. */
  backoffMs?: number;
  maxBackoffMs?: number;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
  log?: SyncLog;
}

const MAX_BATCH = 500;
const APPLY_CHUNK = 100;

function defaultLog(level: 'info' | 'warn' | 'error', event: string, data?: Record<string, unknown>) {
  const line = `[sync] ${event}${data ? ' ' + JSON.stringify(data) : ''}`;
  if (level === 'error') console.error(line);
  else if (level === 'warn') console.warn(line);
  else console.log(line);
}

function marksKey(projectId: string): string {
  return `will_review:${projectId}`;
}

function cursorKey(projectId: string): string {
  return `last_server_seq:${projectId}`;
}

/**
 * Projects this install knows from the server (`GET /projects` / `POST /projects`, T41) but
 * may not hold a `project` row for yet. The default project list includes them, so the first
 * pull brings the project's own `create` op and everything after it (D127). Client-only
 * `sync_state`, never synced.
 */
export const KNOWN_PROJECTS_KEY = 'known_projects';

export async function knownProjects(store: Store): Promise<string[]> {
  const ids = await store.getState<unknown>(KNOWN_PROJECTS_KEY);
  return Array.isArray(ids) ? ids.filter((x): x is string => typeof x === 'string') : [];
}

/** Add project ids to the known list (idempotent); returns the list. A project the server lists again is no longer gone (T226). */
export async function rememberProjects(store: Store, ids: readonly string[]): Promise<string[]> {
  const known = new Set(await knownProjects(store));
  for (const id of ids) known.add(id);
  const list = [...known].sort();
  await store.setState(KNOWN_PROJECTS_KEY, list);
  const gone = await goneProjects(store);
  if (ids.some((id) => gone.includes(id))) await store.setState(GONE_PROJECTS_KEY, gone.filter((id) => !ids.includes(id)));
  return list;
}

/**
 * Projects the server answered `404 unknown project` for (T226, D330): removed there
 * (`docs/ops.md` §4.4). The engine no longer syncs them, the screens no longer list them
 * (`goneProjects`), and their unsent edits are parked in the outbox with the reason — nothing
 * of the local store is deleted, so a project the server lists again (`rememberProjects`) comes
 * straight back. Client-only `sync_state`, never synced.
 */
export const GONE_PROJECTS_KEY = 'gone_projects';

/** What a parked edit of a gone project says on the Sync screen. */
export const PROJECT_GONE_ERROR = 'The server no longer has this project: the edit was not sent.';

export async function goneProjects(store: Store): Promise<string[]> {
  const ids = await store.getState<unknown>(GONE_PROJECTS_KEY);
  return Array.isArray(ids) ? ids.filter((x): x is string => typeof x === 'string') : [];
}

/** The server said this project does not exist: a pull's or a push's `404 unknown project`. */
export function isProjectGone(e: unknown): boolean {
  if (!(e instanceof TransportError) || e.status !== 404) return false;
  return /unknown project/i.test(refusalText(e));
}

/**
 * Forget a project the server no longer has (T226): off the known list, onto the gone list, its
 * pending edits parked with the reason. Returns how many edits were parked. Idempotent.
 */
export async function forgetProject(store: Store, id: string): Promise<number> {
  await store.setState(KNOWN_PROJECTS_KEY, (await knownProjects(store)).filter((x) => x !== id));
  const gone = new Set(await goneProjects(store));
  gone.add(id);
  await store.setState(GONE_PROJECTS_KEY, [...gone].sort());
  let parked = 0;
  for (;;) {
    const batch = await store.outbox(id, 500);
    if (batch.length === 0) return parked;
    await store.quarantine(batch.map((o) => o.op_id), PROJECT_GONE_ERROR);
    parked += batch.length;
  }
}

// --------------------------------------------------------------------- engine

export class SyncEngine {
  private transport: SyncTransport | null;
  private readonly opts: Required<Omit<SyncEngineOptions, 'projects'>> & {
    projects: () => Promise<string[]>;
  };
  private readonly listeners = new Set<(s: SyncStatus) => void>();
  private current: SyncStatus = {
    state: 'idle',
    pendingOps: 0,
    quarantinedOps: 0,
    willReview: 0,
    lastSyncAt: null,
    lastServerSeq: {},
    lastError: null,
    lastFailure: null,
    failures: 0,
    nextAttemptAt: null,
    lastCycle: null,
  };
  private running: Promise<SyncReport> | null = null;
  private timer: unknown = null;
  private started = false;
  private nextAttemptMs = 0;
  /** The cycle in progress accumulates here; `cycle()` resets it. */
  private timing = { pushMs: 0, pullMs: 0, applyMs: 0 };

  constructor(
    readonly store: Store,
    transport: SyncTransport | null,
    opts: SyncEngineOptions = {},
  ) {
    this.transport = transport;
    this.opts = {
      projects: opts.projects ?? (() => this.defaultProjects()),
      library: opts.library ?? false,
      batchSize: Math.max(1, Math.min(opts.batchSize ?? MAX_BATCH, MAX_BATCH)),
      pullLimit: Math.max(1, Math.min(opts.pullLimit ?? MAX_BATCH, MAX_BATCH)),
      applyChunk: Math.max(1, opts.applyChunk ?? APPLY_CHUNK),
      intervalMs: opts.intervalMs ?? 60_000,
      backoffMs: opts.backoffMs ?? 5_000,
      maxBackoffMs: opts.maxBackoffMs ?? 300_000,
      now: opts.now ?? (() => Date.now()),
      setTimer: opts.setTimer ?? ((fn, ms) => setTimeout(fn, ms)),
      clearTimer: opts.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>)),
      log: opts.log ?? defaultLog,
    };
    if (!transport) this.current = { ...this.current, state: 'no_token' };
  }

  // ------------------------------------------------------------------ status

  status(): SyncStatus {
    return this.current;
  }

  /** Subscribe to status changes; returns the unsubscribe function. Called at once with the current status. */
  subscribe(listener: (s: SyncStatus) => void): () => void {
    this.listeners.add(listener);
    listener(this.current);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** Refresh the counts (outbox, marks, cursors) from the store without syncing. */
  async refresh(): Promise<SyncStatus> {
    const pendingOps = await this.store.outboxCount();
    const quarantinedOps = await this.store.quarantinedCount();
    const projects = await this.opts.projects();
    const lastServerSeq: Record<string, number> = {};
    let willReview = 0;
    for (const p of projects) {
      lastServerSeq[p] = await this.cursor(p);
      willReview += Object.keys(await this.marks(p)).length;
    }
    this.set({ pendingOps, quarantinedOps, willReview, lastServerSeq });
    return this.current;
  }

  /** Sync screen Retry: quarantined ops go back to pending and a cycle runs now. */
  async retryQuarantined(projectId?: string): Promise<number> {
    const n = await this.store.requeueQuarantined(projectId);
    if (n > 0) await this.requestSync();
    return n;
  }

  /**
   * T160: the server lost this person's `app_user` row (a restore from an old backup), so it
   * refuses their queued edits as "unknown user"; they re-signed in under the same name and got a
   * new id. Their own edits still in the outbox are stamped with the new id and go with the next
   * cycle (the caller starts or requests it). The caller decides it is the same person (same
   * name); this never touches an op the server has.
   */
  async reattribute(fromUserId: string, toUserId: string): Promise<number> {
    const n = await this.store.reattributeOutbox(fromUserId, toUserId);
    if (n > 0) this.opts.log('warn', 'reattributed', { from: fromUserId, to: toUserId, ops: n });
    return n;
  }

  /** Local pending ops the server will review, for the "will be reviewed" badge. */
  async willBeReviewed(projectId: string): Promise<ReviewMark[]> {
    return Object.values(await this.marks(projectId));
  }

  /** Swap the server connection (sign-in, token change). Null = no server yet. */
  setTransport(transport: SyncTransport | null): void {
    this.transport = transport;
    this.nextAttemptMs = 0;
    this.set({
      state: transport ? (this.current.state === 'no_token' ? 'idle' : this.current.state) : 'no_token',
      failures: 0,
      nextAttemptAt: null,
    });
  }

  // --------------------------------------------------------------- scheduling

  /** Run on an interval (`intervalMs`) until `stop()`. The first cycle runs at once. */
  start(): void {
    if (this.started) return;
    this.started = true;
    void this.tick();
  }

  stop(): void {
    this.started = false;
    if (this.timer != null) {
      this.opts.clearTimer(this.timer);
      this.timer = null;
    }
  }

  get isStarted(): boolean {
    return this.started;
  }

  /** Foreground / user tap: forget the backoff and sync now. */
  requestSync(): Promise<SyncReport> {
    this.nextAttemptMs = 0;
    return this.sync();
  }

  private async tick(): Promise<void> {
    if (!this.started) return;
    await this.sync();
    if (!this.started) return;
    // Next run: the interval, or the backoff if that comes later.
    const wait = Math.max(this.opts.intervalMs, this.nextAttemptMs - this.opts.now());
    this.timer = this.opts.setTimer(() => void this.tick(), wait);
  }

  // -------------------------------------------------------------------- cycle

  /** One cycle for every project. Concurrent calls share the running cycle. */
  sync(): Promise<SyncReport> {
    if (this.running) return this.running;
    this.running = this.cycle().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private async cycle(): Promise<SyncReport> {
    const transport = this.transport;
    if (!transport) {
      await this.refresh();
      this.set({ state: 'no_token' });
      return { outcome: 'no_token', pushed: 0, pulled: 0, projects: [] };
    }
    if (this.opts.now() < this.nextAttemptMs) {
      return { outcome: 'skipped', pushed: 0, pulled: 0, projects: [] };
    }
    this.set({ state: 'syncing' });
    const t0 = this.opts.now();
    this.timing = { pushMs: 0, pullMs: 0, applyMs: 0 };
    // a project the server no longer has is not synced; an edit made on it since is parked (T226)
    const gone = new Set(await goneProjects(this.store));
    const listed = await this.opts.projects();
    for (const id of listed) if (gone.has(id)) await forgetProject(this.store, id);
    const projects = listed.filter((id) => !gone.has(id));
    let pushed = 0;
    let pulled = 0;
    let failure: TransportError | Error | null = null;
    if (projects.length === 0 && transport.ping) {
      // Nothing to push or pull (no project on this iPad yet): the server is still asked, so
      // "Synced" means reached, and airplane mode shows as offline.
      try {
        await transport.ping();
      } catch (e) {
        failure = e as Error;
        this.opts.log('warn', 'ping_failed', { error: String(failure.message) });
      }
    }
    for (const project of projects) {
      try {
        // A library edit made while this cycle ran (after the library's turn) may be the draft
        // type a project's new device names (D292 (2)): it goes before that project's push, or
        // the server refuses the device on the missing type (T198).
        if (projects.includes(LIBRARY_STREAM) && project !== LIBRARY_STREAM && (await this.store.outbox(LIBRARY_STREAM, 1)).length > 0) {
          pushed += await this.push(transport, LIBRARY_STREAM);
        }
        pushed += await this.push(transport, project);
      } catch (e) {
        if (isProjectGone(e)) {
          await this.forget(project, e as TransportError);
          continue;
        }
        failure = e as Error;
        this.opts.log('warn', 'push_failed', { project, error: String(failure.message) });
        // No connection or no sign-in (T04): the pull would fail the same way. Any other refusal
        // (409, 422, 5xx) still lets the pull go ahead so the iPad keeps receiving others' edits.
        if (e instanceof TransportError && (e.failure === 'network' || e.failure === 'auth')) break;
      }
      try {
        pulled += await this.pull(transport, project);
      } catch (e) {
        if (isProjectGone(e)) {
          await this.forget(project, e as TransportError);
          continue;
        }
        failure = e as Error;
        this.opts.log('warn', 'pull_failed', { project, error: String(failure.message) });
        if (e instanceof TransportError && (e.failure === 'network' || e.failure === 'auth')) break;
      }
    }
    await this.refresh();
    const lastCycle: CycleTiming = {
      at: new Date(this.opts.now()).toISOString(),
      ms: this.opts.now() - t0,
      ...this.timing,
      pushed,
      pulled,
      projects: projects.length,
      failed: !!failure,
    };
    if (failure) {
      const failures = this.current.failures + 1;
      const delay = Math.min(this.opts.backoffMs * 2 ** (failures - 1), this.opts.maxBackoffMs);
      this.nextAttemptMs = this.opts.now() + delay;
      const offline = failure instanceof TransportError && failure.failure === 'network';
      this.set({
        state: offline ? 'offline' : 'error',
        failures,
        lastError: failure.message,
        lastFailure: failure instanceof TransportError ? failure.failure : 'server',
        nextAttemptAt: new Date(this.nextAttemptMs).toISOString(),
        lastCycle,
      });
      return { outcome: 'failed', pushed, pulled, projects, error: failure.message };
    }
    this.nextAttemptMs = 0;
    this.set({
      state: 'idle',
      failures: 0,
      lastError: null,
      lastFailure: null,
      nextAttemptAt: null,
      lastSyncAt: lastCycle.at,
      lastCycle,
    });
    this.opts.log('info', 'synced', {
      projects: projects.length,
      pushed,
      pulled,
      ms: lastCycle.ms,
      push_ms: lastCycle.pushMs,
      pull_ms: lastCycle.pullMs,
      apply_ms: lastCycle.applyMs,
    });
    return { outcome: 'ran', pushed, pulled, projects };
  }

  /**
   * The server answered `404 unknown project` (T226): the project was removed there. It is
   * forgotten, its unsent edits parked, and the cycle goes on — one removed project must not
   * fail every other project's sync.
   */
  private async forget(project: string, e: TransportError): Promise<void> {
    const parked = await forgetProject(this.store, project);
    this.opts.log('warn', 'project_gone', { project, parked, error: refusalText(e) });
  }

  // --------------------------------------------------------------------- push

  /** Drain the project's outbox; returns the number of ops the server answered for. */
  private async push(transport: SyncTransport, project: string): Promise<number> {
    let total = 0;
    for (;;) {
      const batch = await this.nextBatch(project);
      if (batch.length === 0) return total;
      total += await this.sendBatch(transport, project, batch);
    }
  }

  /**
   * Push one batch. A refusal (409/422: the server rolled the whole batch back) never blocks
   * the outbox (T75, D145): the op the error names is quarantined with its group; an error
   * naming no op (409 integrity) is narrowed by halving the batch at group boundaries until
   * one group fails alone and is quarantined. Everything else is pushed as usual.
   */
  private async sendBatch(transport: SyncTransport, project: string, batch: StoredOp[]): Promise<number> {
    const since = await this.cursor(project);
    let res: PushResponse;
    const t0 = this.opts.now();
    try {
      res = await transport.push({ project_id: project, since, ops: batch.map(wire) });
      this.timing.pushMs += this.opts.now() - t0;
    } catch (e) {
      this.timing.pushMs += this.opts.now() - t0;
      if (isProjectGone(e)) throw e; // not one bad op: the whole project is gone (T226)
      if (e instanceof TransportError && e.failure === 'rejected') {
        return this.narrowRejection(transport, project, batch, e);
      }
      await this.store.noteOutboxFailure(
        batch.map((o) => o.op_id),
        e instanceof Error ? e.message : String(e),
      );
      throw e;
    }
    await this.store.acknowledgeMany(res.results);
    await this.markFromPush(project, batch, res.results);
    if (res.server_ops.length) await this.applyIncoming(project, res.server_ops);
    // Every op was answered and left the outbox, so the loop always advances; a server that
    // answers for nothing (should not happen) must not spin.
    if (res.results.length === 0) {
      throw new TransportError('server', 'push answered with no results');
    }
    return res.results.length;
  }

  private async narrowRejection(
    transport: SyncTransport,
    project: string,
    batch: StoredOp[],
    e: TransportError,
  ): Promise<number> {
    const named = rejectedOpId(e);
    const culprit = named ? batch.find((o) => o.op_id === named) : undefined;
    const units = groupUnits(batch);
    let quarantine: StoredOp[] | null = null;
    const stranger = unknownUserOf((e.detail as { detail?: { error?: unknown } } | null | undefined)?.detail?.error as string | undefined);
    if (culprit && stranger) {
      // T160: the server refuses every op of a user it has no row for, so all of that user's
      // groups in the batch go at once, not one push per group.
      quarantine = units.filter((u) => u.some((o) => o.user_id.toLowerCase() === stranger)).flat();
      if (!quarantine.includes(culprit)) quarantine.push(culprit);
    } else if (culprit) {
      quarantine = units.find((u) => u.includes(culprit)) ?? [culprit];
    } else if (units.length === 1) {
      quarantine = batch;
    }
    if (quarantine) {
      const ids = quarantine.map((o) => o.op_id);
      const text = refusalText(e);
      await this.store.quarantine(ids, text + (named ? '' : ' (narrowed)'));
      this.opts.log('warn', 'quarantined', { project, ops: ids, error: text, status: e.status ?? null });
      return 0;
    }
    // No op named and more than one group: try each half alone.
    const mid = Math.ceil(units.length / 2);
    let total = 0;
    for (const half of [units.slice(0, mid).flat(), units.slice(mid).flat()]) {
      total += await this.sendBatch(transport, project, half);
    }
    return total;
  }

    /** The next ≤ batchSize outbox ops in client_ts order, never splitting a group. */
  private async nextBatch(project: string): Promise<StoredOp[]> {
    const size = this.opts.batchSize;
    const ops = await this.store.outbox(project, size + 1);
    if (ops.length <= size) return ops;
    const last = ops[size - 1]!;
    const next = ops[size]!;
    let cut = size;
    if (last.group_id != null && next.group_id === last.group_id) {
      while (cut > 0 && ops[cut - 1]!.group_id === last.group_id) cut--;
      if (cut === 0) {
        // A group longer than a batch: send it split; the server reviews the halves apart.
        this.opts.log('warn', 'group_exceeds_batch', { project, group_id: last.group_id });
        cut = size;
      }
    }
    return ops.slice(0, cut);
  }

  // --------------------------------------------------------------------- pull

  /** Page through everything after the cursor; returns the number of ops received. */
  private async pull(transport: SyncTransport, project: string): Promise<number> {
    let total = 0;
    for (;;) {
      const since = await this.cursor(project);
      const t0 = this.opts.now();
      let page: PullResponse;
      try {
        page = await transport.pull(project, since, this.opts.pullLimit);
      } finally {
        this.timing.pullMs += this.opts.now() - t0;
      }
      if (page.ops.length) {
        await this.applyIncoming(project, page.ops);
        total += page.ops.length;
        const last = page.ops[page.ops.length - 1]!.server_seq ?? since;
        await this.store.setState(cursorKey(project), Math.max(since, last));
      } else if (page.server_seq > since) {
        // An empty page under a higher top means ops exist that we were not given (a server
        // reading the top after the page, T74/D144). Never advance past ops never received:
        // keep the cursor and let the next cycle ask again.
        this.opts.log('warn', 'pull_gap', { project, since, server_seq: page.server_seq });
        return total;
      }
      if (!page.has_more) return total;
    }
  }

  /** Materialise pulled ops, `applyChunk` per transaction (T131), in the order given. */
  private async applyIncoming(project: string, ops: Op[]): Promise<void> {
    const t0 = this.opts.now();
    try {
      for (let start = 0; start < ops.length; start += this.opts.applyChunk) {
        const chunk = ops.slice(start, start + this.opts.applyChunk);
        const results = await this.store.applyRemoteMany(chunk);
        await this.markFromPull(project, chunk, results);
        for (let i = 0; i < chunk.length; i++) {
          if (results[i]!.outcome === 'orphan') {
            const op = chunk[i]!;
            this.opts.log('warn', 'orphan', {
              op_id: op.op_id,
              kind: op.kind,
              entity_kind: op.entity_kind,
              entity_id: op.entity_id,
            });
          }
        }
      }
    } finally {
      this.timing.applyMs += this.opts.now() - t0;
    }
  }

  // -------------------------------------------------------------------- marks

  private async marks(project: string): Promise<Record<string, ReviewMark>> {
    return (await this.store.getState<Record<string, ReviewMark>>(marksKey(project))) ?? {};
  }

  /** Pulled ops that collide with local pending ops mark those as "will be reviewed". */
  private async markFromPull(project: string, ops: Op[], results: RemoteResult[]): Promise<void> {
    const marks = await this.marks(project);
    let changed = false;
    for (let i = 0; i < ops.length; i++) {
      for (const pending of results[i]!.collided_pending) {
        if (marks[pending]) continue;
        const local = await this.store.getOp(pending);
        if (!local || local.state !== 'pending') continue;
        marks[pending] = {
          op_id: pending,
          entity_kind: local.entity_kind,
          entity_id: local.entity_id,
          field: local.field,
          source: 'pull',
        };
        changed = true;
      }
    }
    if (changed) await this.store.setState(marksKey(project), marks);
  }

  /** Push results clear the marks of acknowledged ops; a `review` outcome is final (T26). */
  private async markFromPush(project: string, batch: StoredOp[], acks: PushAck[]): Promise<void> {
    const marks = await this.marks(project);
    let changed = false;
    const byId = new Map(batch.map((o) => [o.op_id, o]));
    for (const ack of acks) {
      if (marks[ack.op_id]) {
        delete marks[ack.op_id];
        changed = true;
      }
      if (ack.outcome === 'review') {
        const op = byId.get(ack.op_id);
        this.opts.log('info', 'in_review', {
          op_id: ack.op_id,
          entity_kind: op?.entity_kind,
          entity_id: op?.entity_id,
          field: op?.field,
          review_item_id: ack.review_item_id,
        });
      }
    }
    if (changed) await this.store.setState(marksKey(project), marks);
  }

  // ------------------------------------------------------------------ helpers

  private async cursor(project: string): Promise<number> {
    return (await this.store.getState<number>(cursorKey(project))) ?? 0;
  }

  private async defaultProjects(): Promise<string[]> {
    const rows = await this.store.list<{ id: string }>('project', { includeDeleted: true });
    const ids = new Set(rows.map((r) => r.id));
    for (const p of await this.store.outboxProjects()) ids.add(p);
    for (const p of await knownProjects(this.store)) ids.add(p);
    ids.delete(LIBRARY_STREAM);
    // The library goes first: a project's device may name an app-library type made in the same
    // cycle (deferred FK at the server), while a promotion's link back is a plain id (D184).
    return [...(this.opts.library ? [LIBRARY_STREAM] : []), ...[...ids].sort()];
  }

  private set(patch: Partial<SyncStatus>): void {
    this.current = { ...this.current, ...patch };
    for (const l of this.listeners) l(this.current);
  }
}

/** The op as the server wants it: no local-only state. */
/** The batch as consecutive runs sharing one `group_id` (single ops are runs of one). */
function groupUnits(batch: StoredOp[]): StoredOp[][] {
  const units: StoredOp[][] = [];
  for (const op of batch) {
    const last = units[units.length - 1];
    if (last && op.group_id != null && last[0]!.group_id === op.group_id) last.push(op);
    else units.push([op]);
  }
  return units;
}

/**
 * What a refusal says on the Sync screen (T160): the request and status, then the server's reason
 * from the FastAPI body — `{"detail": "…"}`, `{"detail": {"error", "detail"?}}` or a validation
 * list's `msg`s — so "POST /ops → 422" becomes "POST /ops → 422: unknown user 0190…".
 */
export function refusalText(e: TransportError): string {
  const reason = refusalReason(e.detail);
  return reason ? `${e.message}: ${reason}` : e.message;
}

function refusalReason(body: unknown): string | null {
  const d = (body as { detail?: unknown } | null | undefined)?.detail;
  if (typeof d === 'string') return d;
  if (Array.isArray(d)) {
    const msgs = d.map((x) => (x as { msg?: unknown } | null)?.msg).filter((m): m is string => typeof m === 'string');
    return msgs.length ? msgs.join('; ') : null;
  }
  const inner = (d ?? null) as { error?: unknown; detail?: unknown } | null;
  const parts = [inner?.error, inner?.detail].filter((x): x is string => typeof x === 'string' && x !== '');
  return parts.length ? parts.join(': ') : null;
}

/**
 * The user id in a refusal the server gave because it has no `app_user` row for the op's user
 * (`server/app/sync.py`: "unknown user <uuid>"; T160), read from a quarantined op's stored error.
 */
export function unknownUserOf(error: string | null | undefined): string | null {
  const m = /\bunknown user ([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\b/i.exec(error ?? '');
  return m ? m[1]!.toLowerCase() : null;
}

/** The `op_id` a FastAPI 422 names (`{"detail": {"index", "op_id", "error"}}`), if any. */
export function rejectedOpId(e: TransportError): string | null {
  const d = (e.detail as { detail?: { op_id?: unknown } } | null | undefined)?.detail;
  return typeof d?.op_id === 'string' ? d.op_id : null;
}

function wire(op: StoredOp): Op {
  const out: Op = { ...op };
  delete out.server_seq;
  delete out.server_ts;
  delete out.state;
  return out;
}
