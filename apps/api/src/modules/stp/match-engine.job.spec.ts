import { SchedulerRegistry } from '@nestjs/schedule';
import { Test } from '@nestjs/testing';
import { MatchEngineJob } from './match-engine.job';
import { CreditingService } from './crediting.service';
import { MatchEngineService } from './match-engine.service';
import { APP_CONFIG, type AppConfig } from '../../config/app-config';

const summary = {
  runId: 'r',
  claimed: 0,
  reclaimed: 0,
  matched: 0,
  noMatch: 0,
  multipleCustomers: 0,
  customerSuspended: 0,
  errors: 0,
  durationMs: 1,
};

/** A stand-in for the engine, so the job's own behaviour can be examined on its own. */
function engineThat(behaviour: () => Promise<typeof summary>) {
  const calls: string[] = [];
  const engine = {
    runOnce: async (runId: string) => {
      calls.push(runId);
      return behaviour();
    },
  } as unknown as MatchEngineService;
  return { engine, calls };
}

const config = (matchEngineEnabled: boolean) => ({ matchEngineEnabled }) as AppConfig;

/** Crediting runs after the engine in the same tick; these tests are about the engine. */
const crediting = { runOnce: async () => ({}) } as unknown as CreditingService;

describe('MatchEngineJob', () => {
  it('runs the engine', async () => {
    const { engine, calls } = engineThat(async () => summary);
    await new MatchEngineJob(engine, crediting, config(true)).run();
    expect(calls).toHaveLength(1);
  });

  it('gives each run its own id, so a run can be found in the audit log', async () => {
    const { engine, calls } = engineThat(async () => summary);
    const job = new MatchEngineJob(engine, crediting, config(true));
    await job.run();
    await job.run();
    expect(calls[0]).not.toBe(calls[1]);
    // UUIDv7, so run ids sort by time.
    expect(calls[0]?.[14]).toBe('7');
  });

  it('does nothing when the schedule is switched off', async () => {
    // Off in tests: a run firing mid-test would claim that test's deposits.
    const { engine, calls } = engineThat(async () => summary);
    await new MatchEngineJob(engine, crediting, config(false)).run();
    expect(calls).toEqual([]);
  });

  it('skips a tick while the previous run is still going', async () => {
    // A run slower than five minutes must not have the next tick pile up behind it. What it
    // has not reached is still NEW, so the tick after that takes it.
    let release: () => void = () => {};
    const slow = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { engine, calls } = engineThat(async () => {
      await slow;
      return summary;
    });
    const job = new MatchEngineJob(engine, crediting, config(true));

    const first = job.run();
    await job.run();
    expect(calls).toHaveLength(1);

    release();
    await first;
    // Once it finishes, the next tick runs normally.
    await job.run();
    expect(calls).toHaveLength(2);
  });

  it('never lets a failed run reach the scheduler', async () => {
    /**
     * An unhandled rejection from a scheduled job takes the Node process down, which would
     * turn one bad run into an outage. The run is logged and swallowed; whatever it claimed
     * comes back when its lease expires.
     */
    const { engine } = engineThat(async () => {
      throw new Error('the database went away');
    });
    const job = new MatchEngineJob(engine, crediting, config(true));
    await expect(job.run()).resolves.toBeUndefined();
  });

  it('frees the lock after a failed run, so the next tick is not blocked for ever', async () => {
    // The guard is in a `finally`. Without that, one failure would stop the engine
    // permanently and nothing would say why.
    let fail = true;
    const { engine, calls } = engineThat(async () => {
      if (fail) throw new Error('transient');
      return summary;
    });
    const job = new MatchEngineJob(engine, crediting, config(true));
    await job.run();
    fail = false;
    await job.run();
    expect(calls).toHaveLength(2);
  });

  it('is registered on a five-minute schedule', async () => {
    /**
     * The decorator is what makes this run at all, and nothing else in the suite would notice
     * if it were removed — the pipeline would simply stop moving, silently, in production.
     */
    const moduleRef = await Test.createTestingModule({
      providers: [
        MatchEngineJob,
        { provide: MatchEngineService, useValue: engineThat(async () => summary).engine },
        { provide: CreditingService, useValue: crediting },
        { provide: APP_CONFIG, useValue: config(false) },
      ],
      imports: [(await import('@nestjs/schedule')).ScheduleModule.forRoot()],
    }).compile();
    const app = await moduleRef.init();

    const registry = app.get(SchedulerRegistry);
    expect(registry.doesExist('cron', 'match-engine')).toBe(true);

    await app.close();
  });
});
