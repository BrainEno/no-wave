import type { ServerResponse } from "node:http";
import { collectionReadBudgetFor } from "./collection-read-budget.ts";

/**
 * The cancellation and the checkpoint a directory read hands to the database.
 *
 * The four directory reads are collection reads, so they run inside a
 * {@link CollectionReadBudget}: the budget ends the request when the client
 * goes away and when the deadline passes, and its signal is what the stores
 * watch. A read that nobody is waiting for must not start a scan, and a read
 * that is cancelled while it runs must stop it — on PostgreSQL the driver
 * cancels the statement, on SQLite the next statement never begins.
 *
 * The signal is built the same way the article collection builds it (see
 * `articleReadOptions`): the budget's signal, joined with a controller that
 * fires when the response closes. A request that has no budget at all — the
 * route table is the only thing that decides that, and every directory read
 * is in it — still gets a signal, so a store never has to ask whether one is
 * there.
 *
 * The checkpoint is the other half: the signal stops the *database*, and the
 * checkpoint stops the *response*. A read whose budget ended while it was
 * waiting must not answer 200 afterwards — the budget has already answered
 * 504 — so the route asks the budget whether the read is still the one the
 * client is waiting for before it writes anything.
 */
export function directoryReadOptions(response: ServerResponse): { signal: AbortSignal; checkpoint: () => void } {
  const readBudget = collectionReadBudgetFor(response);
  readBudget?.checkpoint();
  const controller = new AbortController();
  const detach = () => { response.off("finish", detach); response.off("close", close); };
  const close = () => { controller.abort(); detach(); };
  response.once("finish", detach);
  response.once("close", close);
  if (response.destroyed || response.writableEnded) close();
  return {
    signal: readBudget ? AbortSignal.any([controller.signal, readBudget.signal]) : controller.signal,
    checkpoint: () => readBudget?.checkpoint(),
  };
}
