export interface PollerOptions<T> {
  load: () => Promise<T>;
  onData: (data: T) => void;
  onError: (error: unknown) => void;
  /** How long to wait before the next call, given how many failed in a row. */
  delay: (failures: number) => number;
}

export interface Poller {
  /** Loads as soon as possible; settles once a load that began after this call is done. */
  refresh: () => Promise<void>;
  /** Drops the answer of a call that is still in flight, because it predates a change. */
  invalidate: () => void;
  stop: () => void;
}

/**
 * Calls `load` again and again, never two at a time. Every controller call can
 * take up to 30 seconds while the desktop host starts the controller, so calls
 * made on a plain interval would pile up and answer out of order.
 */
export function createPoller<T>({ load, onData, onError, delay }: PollerOptions<T>): Poller {
  let stopped = false;
  let running = false;
  let again = false;
  let generation = 0;
  let failures = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let waiting: Array<() => void> = [];

  const release = (callers: Array<() => void>) => callers.forEach((done) => done());

  const run = async () => {
    clearTimeout(timer);
    if (stopped || running) {
      again = running;
      return;
    }

    running = true;
    again = false;
    const startedIn = generation;
    const callers = waiting;
    waiting = [];
    let stale = false;

    try {
      const data = await load();
      failures = 0;
      stale = startedIn !== generation;
      if (!stopped && !stale) {
        onData(data);
      }
    } catch (error) {
      failures += 1;
      if (!stopped) {
        onError(error);
      }
    }

    running = false;
    if (stopped) {
      release([...callers, ...waiting]);
      return;
    }
    if (stale) {
      waiting = [...callers, ...waiting];
    } else {
      release(callers);
    }
    timer = setTimeout(() => void run(), again || stale ? 0 : delay(failures));
  };

  void run();

  return {
    refresh: () =>
      new Promise<void>((resolve) => {
        if (stopped) {
          resolve();
          return;
        }
        waiting.push(resolve);
        void run();
      }),
    invalidate: () => {
      generation += 1;
    },
    stop: () => {
      stopped = true;
      clearTimeout(timer);
      if (!running) {
        release(waiting);
        waiting = [];
      }
    },
  };
}
