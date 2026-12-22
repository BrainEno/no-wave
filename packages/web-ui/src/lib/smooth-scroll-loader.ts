/**
 * On-demand dynamic loader for GSAP, ScrollTrigger, ScrollSmoother, and
 * page-level motion choreography (issue #444).
 *
 * Keeping these imports strictly dynamic removes GSAP and its scroll plugins
 * (~32 KiB gzip) from the root layout bundle so tool/auth/reduced-motion routes
 * never download or parse smooth-scrolling code on initial load, while home and
 * reading routes mount the exact same scroll and motion experience lazily.
 */

import type gsapType from "gsap";
import type { ScrollTrigger as ScrollTriggerType } from "gsap/ScrollTrigger";
import type { ScrollSmoother as ScrollSmootherType } from "gsap/ScrollSmoother";

export type GsapCore = typeof gsapType;
export type ScrollTriggerStatic = typeof ScrollTriggerType;
export type ScrollSmootherStatic = typeof ScrollSmootherType;

export type SmoothScrollRuntime = {
  gsap: GsapCore;
  ScrollTrigger: ScrollTriggerStatic;
  ScrollSmoother: ScrollSmootherStatic;
};

export type PageMotionModule = {
  setupPageMotion: () => { revert(): void };
};

export type SmoothScrollHandle = {
  isReady(): boolean;
  setSmooth(value: number): void;
  scrollTop(): number | null;
  scrollTop(value: number): void;
  scrollTo(target: Element, smooth: boolean, position: string): boolean;
  updateTrigger(): void;
  destroy(): void;
};

export type PageMotionHandle = {
  refresh(): void;
  revert(): void;
};

let gsapCorePromise: Promise<GsapCore> | null = null;
let smoothRuntimePromise: Promise<SmoothScrollRuntime> | null = null;
let pageMotionPromise: Promise<PageMotionModule> | null = null;

export function loadGsapCore(): Promise<GsapCore> {
  if (!gsapCorePromise) {
    gsapCorePromise = import("gsap").then((mod) => mod.default);
  }
  return gsapCorePromise;
}

export function loadSmoothScrollRuntime(): Promise<SmoothScrollRuntime> {
  if (!smoothRuntimePromise) {
    smoothRuntimePromise = Promise.all([
      loadGsapCore(),
      import("gsap/ScrollTrigger"),
      import("gsap/ScrollSmoother"),
    ]).then(([gsap, triggerMod, smootherMod]) => {
      const { ScrollTrigger } = triggerMod;
      const { ScrollSmoother } = smootherMod;
      gsap.registerPlugin(ScrollTrigger, ScrollSmoother);
      return { gsap, ScrollTrigger, ScrollSmoother };
    });
  }
  return smoothRuntimePromise;
}

export function loadPageMotionModule(): Promise<PageMotionModule> {
  if (!pageMotionPromise) {
    pageMotionPromise = import("@/components/motion/page-motion.ts");
  }
  return pageMotionPromise;
}

export type MountSmoothScrollOptions = {
  wrapper: string;
  content: string;
  initialSmooth: number;
  onVelocity: (velocity: number) => void;
  onDecay: () => void;
  onActiveChange?: (active: boolean) => void;
  loadRuntime?: () => Promise<SmoothScrollRuntime>;
};

/**
 * Lazily loads the smooth-scroll runtime and mounts a `ScrollSmoother` +
 * velocity `ScrollTrigger` instance. If `destroy()` is called before the
 * dynamic import settles, no instance is ever created or leaked.
 */
export function mountSmoothScroll(options: MountSmoothScrollOptions): SmoothScrollHandle {
  const loadRuntime = options.loadRuntime ?? loadSmoothScrollRuntime;
  let disposed = false;
  let desiredSmooth = options.initialSmooth;
  let instance: ScrollSmootherType | null = null;
  let runtimeRef: SmoothScrollRuntime | null = null;
  let velocityTrigger: { kill(): void } | null = null;

  void loadRuntime()
    .then((runtime) => {
      if (disposed) return;
      runtimeRef = runtime;
      const { gsap, ScrollTrigger, ScrollSmoother } = runtime;
      instance = ScrollSmoother.create({
        wrapper: options.wrapper,
        content: options.content,
        smooth: desiredSmooth,
        effects: true,
      });
      options.onActiveChange?.(true);
      velocityTrigger = ScrollTrigger.create({
        onUpdate(self) {
          options.onVelocity(gsap.utils.clamp(-1, 1, self.getVelocity() / 3000));
        },
      });
      gsap.ticker.add(options.onDecay);
    })
    .catch(() => {
      // Dynamic chunk load failure degrades cleanly to native browser scrolling.
    });

  function scrollTop(): number | null;
  function scrollTop(value: number): void;
  function scrollTop(value?: number): number | null | void {
    if (typeof value === "number") {
      instance?.scrollTop(value);
      return;
    }
    return instance ? instance.scrollTop() : null;
  }

  return {
    isReady(): boolean {
      return instance !== null && !disposed;
    },
    setSmooth(value: number): void {
      desiredSmooth = value;
      instance?.smooth(value);
    },
    scrollTop,
    scrollTo(target: Element, smooth: boolean, position: string): boolean {
      if (!instance || disposed) return false;
      instance.scrollTo(target, smooth, position);
      return true;
    },
    updateTrigger(): void {
      runtimeRef?.ScrollTrigger.update();
    },
    destroy(): void {
      if (disposed) return;
      disposed = true;
      if (runtimeRef) {
        runtimeRef.gsap.ticker.remove(options.onDecay);
      }
      velocityTrigger?.kill();
      velocityTrigger = null;
      if (instance) {
        instance.kill();
        instance = null;
        options.onActiveChange?.(false);
      }
      runtimeRef = null;
    },
  };
}

export type MountPageMotionOptions = {
  loadMotion?: () => Promise<PageMotionModule>;
  loadRuntime?: () => Promise<SmoothScrollRuntime>;
  scheduleFrame?: (callback: () => void) => number;
  cancelFrame?: (handle: number) => void;
};

/**
 * Lazily loads `setupPageMotion()` and triggers a single `ScrollTrigger.refresh()`
 * on the next animation frame. Cancelling via `revert()` before the dynamic
 * import settles prevents any animations from binding to a stale route.
 */
export function mountPageMotion(options: MountPageMotionOptions = {}): PageMotionHandle {
  const loadMotion = options.loadMotion ?? loadPageMotionModule;
  const loadRuntime = options.loadRuntime ?? loadSmoothScrollRuntime;
  const scheduleFrame =
    options.scheduleFrame ?? ((cb: () => void) => window.requestAnimationFrame(cb));
  const cancelFrame = options.cancelFrame ?? ((id: number) => window.cancelAnimationFrame(id));

  let reverted = false;
  let activeContext: { revert(): void } | null = null;
  let refreshFrameId = 0;
  let triggerStatic: ScrollTriggerStatic | null = null;

  const scheduleRefresh = () => {
    if (reverted || !triggerStatic) return;
    cancelFrame(refreshFrameId);
    const trigger = triggerStatic;
    refreshFrameId = scheduleFrame(() => {
      if (!reverted) trigger.refresh();
    });
  };

  void Promise.all([loadMotion(), loadRuntime()])
    .then(([motionMod, runtime]) => {
      if (reverted) return;
      triggerStatic = runtime.ScrollTrigger;
      activeContext = motionMod.setupPageMotion();
      scheduleRefresh();
    })
    .catch(() => {
      // Motion chunk load failure leaves content visible with native scroll.
    });

  return {
    refresh(): void {
      scheduleRefresh();
    },
    revert(): void {
      if (reverted) return;
      reverted = true;
      cancelFrame(refreshFrameId);
      refreshFrameId = 0;
      activeContext?.revert();
      activeContext = null;
      triggerStatic = null;
    },
  };
}
