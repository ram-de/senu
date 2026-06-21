/**
 * Async job queue interface (ARCHITECTURE.md stack: Redis/queue for payout +
 * completion processing). Interface + in-memory mock only; NO real network/Redis.
 * The live queue (BullMQ/Redis) is injected at the app edge.
 */

export interface QueueJob<T> {
  id: string;
  name: string;
  data: T;
}

export interface Queue {
  enqueue<T>(name: string, data: T): Promise<QueueJob<T>>;
}

/** In-memory queue capturing enqueued jobs for assertions / synchronous drain. */
export class InMemoryQueue implements Queue {
  readonly jobs: QueueJob<unknown>[] = [];
  private seq = 0;

  async enqueue<T>(name: string, data: T): Promise<QueueJob<T>> {
    const job: QueueJob<T> = { id: `job_${++this.seq}`, name, data };
    this.jobs.push(job as QueueJob<unknown>);
    return job;
  }

  /** Test helper: jobs enqueued under a given name. */
  jobsNamed(name: string): QueueJob<unknown>[] {
    return this.jobs.filter((j) => j.name === name);
  }
}
