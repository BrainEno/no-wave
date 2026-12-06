import assert from "node:assert/strict";
import test from "node:test";

import {
  closeSqliteDatabase,
  SqliteCloseError,
  sqliteCloseRemedy,
} from "./sqlite-lifecycle.ts";

/** A database that records how it was closed. */
function fakeDatabase({
  failWith,
  isOpen,
}: {
  readonly failWith?: Error;
  readonly isOpen?: boolean;
} = {}) {
  const state = { closed: false, closeCalls: 0 };
  return {
    state,
    database: {
      close() {
        state.closeCalls += 1;
        if (failWith) throw failWith;
        state.closed = true;
      },
      ...(isOpen === undefined ? {} : { isOpen }),
    },
  };
}

test("a database that is already closed is not closed twice", () => {
  const { database, state } = fakeDatabase({ isOpen: false });
  closeSqliteDatabase({ database });
  assert.equal(state.closeCalls, 0);
});

test("a missing database is not an error", () => {
  closeSqliteDatabase({ database: null });
  closeSqliteDatabase({ database: undefined });
});

test("a database is closed once, and closing is not an error twice", () => {
  const { database, state } = fakeDatabase();
  closeSqliteDatabase({ database });
  assert.equal(state.closeCalls, 1);
  assert.equal(state.closed, true);
  // The shutdown path may run twice (a signal and a normal exit). The
  // second close is a no-op rather than a crash.
  closeSqliteDatabase({ database: { ...database, isOpen: false } });
  assert.equal(state.closeCalls, 1);
});

test("a failure to close is explained instead of being thrown raw", () => {
  const failure = Object.assign(new Error("database is locked"), {
    code: "EBUSY",
  });
  const { database } = fakeDatabase({ failWith: failure });
  assert.throws(
    () => closeSqliteDatabase({ database, runtime: "bun", platform: "win32" }),
    (error: unknown) => {
      assert.ok(error instanceof SqliteCloseError);
      assert.equal(error.code, "EBUSY");
      assert.equal(error.runtime, "bun");
      assert.equal(error.platform, "win32");
      assert.match(error.message, /could not be closed under bun on win32/);
      assert.match(error.message, /EBUSY/);
      assert.match(error.message, /database is locked/);
      assert.match(error.remedy, /Node\.js/);
      assert.match(error.remedy, /PostgreSQL/);
      return true;
    },
  );
});

test("a failure without a driver code still says what happened", () => {
  const { database } = fakeDatabase({ failWith: new Error("boom") });
  assert.throws(
    () => closeSqliteDatabase({ database, runtime: "node", platform: "linux" }),
    (error: unknown) => {
      assert.ok(error instanceof SqliteCloseError);
      assert.equal(error.code, null);
      assert.match(error.message, /boom/);
      assert.match(error.remedy, /Release the statements/);
      return true;
    },
  );
});

test("the remedy names the runtime and the platform it applies to", () => {
  const windowsBun = sqliteCloseRemedy({ runtime: "bun", platform: "win32" });
  assert.match(windowsBun, /Bun on Windows/);
  assert.match(windowsBun, /DATABASE_PROVIDER=postgres/);
  const elsewhere = sqliteCloseRemedy({ runtime: "node", platform: "linux" });
  assert.doesNotMatch(elsewhere, /Windows/);
  assert.match(elsewhere, /statements/);
});
