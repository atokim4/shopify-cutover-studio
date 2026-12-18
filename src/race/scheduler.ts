/**
 * Discrete-event scheduler on a virtual clock. Workers are generators that yield commands; nothing waits for real
 * time, so 100 runs of 50 workers finish in milliseconds and a seed always gives the same interleaving.
 */
export class Semaphore {
  private used = 0;
  readonly waiters: Task[] = [];
  constructor(readonly capacity: number) {}
  tryTake(): boolean {
    if (this.used >= this.capacity) return false;
    this.used++;
    return true;
  }
  release(sim: Scheduler): void {
    const next = this.waiters.shift();
    if (next)
      sim.wake(next); // hand the slot straight over, FIFO
    else this.used--;
  }
}

export class Flight<T> {
  done = false;
  value: T | undefined;
  readonly waiters: Task[] = [];
  finish(sim: Scheduler, value: T): void {
    this.done = true;
    this.value = value;
    for (const w of this.waiters.splice(0)) sim.wake(w);
  }
}

export type Cmd = { sleep: number } | { take: Semaphore } | { join: Flight<unknown> };
export type Proc = Generator<Cmd, void, void>;

interface Task {
  readonly gen: Proc;
  readonly id: number;
}

export class Scheduler {
  now = 0;
  private seq = 0;
  private queue: { at: number; seq: number; task: Task }[] = [];
  private ids = 0;

  spawn(gen: Proc, delay = 0): void {
    this.push(this.now + delay, { gen, id: this.ids++ });
  }

  wake(task: Task): void {
    this.push(this.now, task);
  }

  private push(at: number, task: Task): void {
    const item = { at, seq: this.seq++, task };
    // keep sorted by (at, seq); queues are small, binary insert is plenty
    let lo = 0;
    let hi = this.queue.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      const q = this.queue[mid]!;
      if (q.at < at || (q.at === at && q.seq < item.seq)) lo = mid + 1;
      else hi = mid;
    }
    this.queue.splice(lo, 0, item);
  }

  run(limitMs = 10 * 60 * 1000): void {
    let steps = 0;
    while (this.queue.length) {
      const { at, task } = this.queue.shift()!;
      if (at > limitMs)
        throw new Error(`simulation passed ${limitMs} ms of virtual time; a worker never finished`);
      if (++steps > 5_000_000) throw new Error("simulation step budget exhausted");
      this.now = at;
      const r = task.gen.next();
      if (r.done) continue;
      const cmd = r.value;
      if ("sleep" in cmd) this.push(this.now + Math.max(0, cmd.sleep), task);
      else if ("take" in cmd) {
        if (cmd.take.tryTake()) this.push(this.now, task);
        else cmd.take.waiters.push(task);
      } else if (cmd.join.done) this.push(this.now, task);
      else cmd.join.waiters.push(task);
    }
  }
}
