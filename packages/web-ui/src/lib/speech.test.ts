import assert from "node:assert/strict";
import test from "node:test";
import { speakSequence } from "./speech.ts";

interface FakeUtterance {
  text: string;
  lang: string;
  onend: (() => void) | null;
  onerror: (() => void) | null;
}

function installFakeSpeech() {
  const spoken: FakeUtterance[] = [];
  let cancelCount = 0;

  class MockUtterance {
    text: string;
    lang = "";
    onend: (() => void) | null = null;
    onerror: (() => void) | null = null;
    constructor(text: string) {
      this.text = text;
    }
  }

  const prevWindow = (globalThis as { window?: unknown }).window;
  const prevUtterance = (globalThis as { SpeechSynthesisUtterance?: unknown }).SpeechSynthesisUtterance;
  (globalThis as { SpeechSynthesisUtterance?: unknown }).SpeechSynthesisUtterance = MockUtterance;
  (globalThis as { window?: unknown }).window = {
    SpeechSynthesisUtterance: MockUtterance,
    speechSynthesis: {
      speak(u: FakeUtterance) {
        spoken.push(u);
      },
      cancel() {
        cancelCount += 1;
      },
    },
  };

  return {
    spoken,
    get cancelCount() {
      return cancelCount;
    },
    restore() {
      if (prevWindow === undefined) {
        delete (globalThis as { window?: unknown }).window;
      } else {
        (globalThis as { window?: unknown }).window = prevWindow;
      }
      if (prevUtterance === undefined) {
        delete (globalThis as { SpeechSynthesisUtterance?: unknown }).SpeechSynthesisUtterance;
      } else {
        (globalThis as { SpeechSynthesisUtterance?: unknown }).SpeechSynthesisUtterance = prevUtterance;
      }
    },
  };
}

test("stop then restart does not fire onTakeover and cleanly starts the new reading", () => {
  const env = installFakeSpeech();
  try {
    let firstTakeover = 0;
    let firstDone = 0;
    const first = speakSequence(["第一段", "第二段"], "zh-CN", {
      onTakeover: () => { firstTakeover += 1; },
      onDone: () => { firstDone += 1; },
    });
    assert.equal(env.spoken.length, 1);
    assert.equal(env.spoken[0]?.text, "第一段");

    first.stop();
    first.stop(); // idempotent
    assert.equal(env.cancelCount, 1);
    // Simulate engine firing onend after cancel()
    env.spoken[0]?.onend?.();
    assert.equal(firstDone, 0);
    assert.equal(env.spoken.length, 1);

    let secondTakeover = 0;
    const secondChunks: number[] = [];
    const second = speakSequence(["重新开始第一段", "重新开始第二段"], "zh-CN", {
      onChunk: (i) => { secondChunks.push(i); },
      onTakeover: () => { secondTakeover += 1; },
    });
    assert.equal(firstTakeover, 0, "stopped reading must not receive onTakeover on restart");
    assert.equal(secondTakeover, 0);
    assert.deepEqual(secondChunks, [0]);
    assert.equal(env.spoken.length, 2);
    assert.equal(env.spoken[1]?.text, "重新开始第一段");

    second.stop();
  } finally {
    env.restore();
  }
});

test("natural completion followed by restart does not fire onTakeover", () => {
  const env = installFakeSpeech();
  try {
    let firstTakeover = 0;
    let firstDone = 0;
    speakSequence(["唯一一段"], "zh-CN", {
      onTakeover: () => { firstTakeover += 1; },
      onDone: () => { firstDone += 1; },
    });
    env.spoken[0]?.onend?.();
    assert.equal(firstDone, 1);

    const secondChunks: number[] = [];
    const second = speakSequence(["再次播放"], "zh-CN", {
      onChunk: (i) => { secondChunks.push(i); },
    });
    assert.equal(firstTakeover, 0);
    assert.deepEqual(secondChunks, [0]);
    second.stop();
  } finally {
    env.restore();
  }
});

test("starting a new reading while another is active fires onTakeover exactly once", () => {
  const env = installFakeSpeech();
  try {
    let firstTakeover = 0;
    speakSequence(["朗读A"], "zh-CN", {
      onTakeover: () => { firstTakeover += 1; },
    });
    const second = speakSequence(["朗读B"], "zh-CN");
    assert.equal(firstTakeover, 1);
    assert.equal(env.spoken[1]?.text, "朗读B");
    second.stop();
  } finally {
    env.restore();
  }
});
