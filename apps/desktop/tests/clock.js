import { mock, test } from 'node:test';

/** Waits on the clock of the test. */
export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Lets time pass in small steps, so that everything that waits gets its turn in order. */
export async function pass(ms) {
  for (let passed = 0; passed < ms; passed += 100) {
    mock.timers.tick(Math.min(100, ms - passed));
    for (let turn = 0; turn < 25; turn += 1) {
      await Promise.resolve();
    }
  }
}

/** A test on a clock that only moves when it is told to. */
export const timed = (name, steps) =>
  test(name, async () => {
    mock.timers.enable({ apis: ['setTimeout'] });
    try {
      await steps();
    } finally {
      mock.timers.reset();
    }
  });
