import assert from "node:assert/strict";
import test from "node:test";

import {
  mountPageMotion,
  mountSmoothScroll,
  type PageMotionModule,
  type SmoothScrollRuntime,
} from "./smooth-scroll-loader.ts";

function createFakeRuntime() {
  const events: string[] = [];
  let currentSmooth = 0;
  let currentScrollTop = 0;
  let velocityCallback: ((self: { getVelocity(): number }) => void) | null = null;
  const tickerListeners = new Set<() => void>();

  const smootherInstance = {
    smooth(value?: number) {
      if (typeof value === "number") {
        currentSmooth = value;
        events.push(`smooth:${value}`);
      }
      return currentSmooth;
    },
    scrollTop(value?: number) {
      if (typeof value === "number") {
        currentScrollTop = value;
        events.push(`scrollTop:${value}`);
        return currentScrollTop;
      }
      return currentScrollTop;
    },
    scrollTo(_target: Element, smooth: boolean, position: string) {
      events.push(`scrollTo:${smooth}:${position}`);
    },
    kill() {
      events.push("smoother:kill");
    },
  };

  const runtime = {
    gsap: {
      utils: {
        clamp(min: number, max: number, value: number) {
          return Math.max(min, Math.min(max, value));
        },
      },
      ticker: {
        add(fn: () => void) {
          tickerListeners.add(fn);
          events.push("ticker:add");
        },
        remove(fn: () => void) {
          tickerListeners.delete(fn);
          events.push("ticker:remove");
        },
      },
    },
    ScrollTrigger: {
      create(config: { onUpdate: (self: { getVelocity(): number }) => void }) {
        velocityCallback = config.onUpdate;
        events.push("trigger:create");
        return {
          kill() {
            events.push("trigger:kill");
          },
        };
      },
      update() {
        events.push("trigger:update");
      },
      refresh() {
        events.push("trigger:refresh");
      },
    },
    ScrollSmoother: {
      create(config: { smooth: number }) {
        currentSmooth = config.smooth;
        events.push(`smoother:create:${config.smooth}`);
        return smootherInstance;
      },
    },
  } as unknown as SmoothScrollRuntime;

  return {
    runtime,
    events,
    tickerListeners,
    fireVelocity(raw: number) {
      velocityCallback?.({ getVelocity: () => raw });
    },
  };
}

test("mountSmoothScroll defers creation until runtime loads, applies queued smooth changes, and cleans up cleanly", async () => {
  const fake = createFakeRuntime();
  let resolveRuntime!: (rt: SmoothScrollRuntime) => void;
  const pending = new Promise<SmoothScrollRuntime>((resolve) => {
    resolveRuntime = resolve;
  });

  const activeStates: boolean[] = [];
  const velocities: number[] = [];
  const decay = () => {};

  const handle = mountSmoothScroll({
    wrapper: "#smooth-wrapper",
    content: "#smooth-content",
    initialSmooth: 1.2,
    onVelocity: (v) => velocities.push(v),
    onDecay: decay,
    onActiveChange: (active) => activeStates.push(active),
    loadRuntime: () => pending,
  });

  assert.equal(handle.isReady(), false);
  assert.equal(handle.scrollTop(), null);
  assert.equal(handle.scrollTo({} as Element, true, "top 24px"), false);

  // Updating smooth factor before runtime finishes loading is applied on creation.
  handle.setSmooth(0.55);

  resolveRuntime(fake.runtime);
  await Promise.resolve();
  await Promise.resolve();

  assert.equal(handle.isReady(), true);
  assert.deepEqual(activeStates, [true]);
  assert.ok(fake.events.includes("smoother:create:0.55"));
  assert.ok(fake.events.includes("trigger:create"));
  assert.ok(fake.events.includes("ticker:add"));

  fake.fireVelocity(6000);
  fake.fireVelocity(-1500);
  assert.deepEqual(velocities, [1, -0.5]);

  handle.scrollTop(240);
  assert.equal(handle.scrollTop(), 240);
  assert.equal(handle.scrollTo({} as Element, true, "top 24px"), true);
  handle.updateTrigger();
  assert.ok(fake.events.includes("trigger:update"));

  handle.destroy();
  handle.destroy(); // Idempotent second destroy.
  assert.equal(handle.isReady(), false);
  assert.deepEqual(activeStates, [true, false]);
  assert.ok(fake.events.includes("ticker:remove"));
  assert.ok(fake.events.includes("trigger:kill"));
  assert.ok(fake.events.includes("smoother:kill"));
});

test("mountSmoothScroll never creates an instance when destroyed before dynamic import resolves", async () => {
  const fake = createFakeRuntime();
  let resolveRuntime!: (rt: SmoothScrollRuntime) => void;
  const pending = new Promise<SmoothScrollRuntime>((resolve) => {
    resolveRuntime = resolve;
  });

  const activeStates: boolean[] = [];
  const handle = mountSmoothScroll({
    wrapper: "#smooth-wrapper",
    content: "#smooth-content",
    initialSmooth: 1.2,
    onVelocity: () => {},
    onDecay: () => {},
    onActiveChange: (active) => activeStates.push(active),
    loadRuntime: () => pending,
  });

  handle.destroy();
  resolveRuntime(fake.runtime);
  await Promise.resolve();
  await Promise.resolve();

  assert.equal(handle.isReady(), false);
  assert.deepEqual(activeStates, []);
  assert.deepEqual(fake.events, []);
});

test("mountSmoothScroll degrades gracefully if dynamic import rejects", async () => {
  const handle = mountSmoothScroll({
    wrapper: "#smooth-wrapper",
    content: "#smooth-content",
    initialSmooth: 1.2,
    onVelocity: () => {},
    onDecay: () => {},
    loadRuntime: () => Promise.reject(new Error("chunk failed")),
  });

  await Promise.resolve();
  await Promise.resolve();

  assert.equal(handle.isReady(), false);
  handle.destroy();
});

test("mountPageMotion loads setupPageMotion lazily, refreshes on frame, and cancels cleanly before load", async () => {
  const fake = createFakeRuntime();
  let setupCalls = 0;
  let revertCalls = 0;
  const frames = new Map<number, () => void>();
  let nextFrameId = 1;

  const motionMod: PageMotionModule = {
    setupPageMotion() {
      setupCalls += 1;
      return {
        revert() {
          revertCalls += 1;
        },
      };
    },
  };

  const active = mountPageMotion({
    loadMotion: () => Promise.resolve(motionMod),
    loadRuntime: () => Promise.resolve(fake.runtime),
    scheduleFrame(cb) {
      const id = nextFrameId++;
      frames.set(id, cb);
      return id;
    },
    cancelFrame(id) {
      frames.delete(id);
    },
  });

  await Promise.resolve();
  await Promise.resolve();
  assert.equal(setupCalls, 1);
  assert.equal(frames.size, 1);
  for (const cb of frames.values()) cb();
  assert.ok(fake.events.includes("trigger:refresh"));

  active.revert();
  assert.equal(revertCalls, 1);

  // Now verify early cancellation before promise resolves.
  let resolveMotion!: (m: PageMotionModule) => void;
  const pendingMotion = new Promise<PageMotionModule>((resolve) => {
    resolveMotion = resolve;
  });
  const cancelled = mountPageMotion({
    loadMotion: () => pendingMotion,
    loadRuntime: () => Promise.resolve(fake.runtime),
    scheduleFrame: () => 99,
    cancelFrame: () => {},
  });
  cancelled.revert();
  resolveMotion(motionMod);
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(setupCalls, 1, "cancelled handle must never invoke setupPageMotion");
});
