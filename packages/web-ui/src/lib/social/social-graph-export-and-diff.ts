import type { Locale } from "@/lib/content.ts";
import type { InteractionProfile } from "@/lib/interaction-lists.ts";
import { summarizeFollowGraph, type FollowGraphSnapshot } from "./relationship-state.ts";

export type FollowGraphDiff = Readonly<{
  gainedFollowers: readonly InteractionProfile[];
  lostFollowerIds: readonly string[];
  newlyFollowed: readonly InteractionProfile[];
  unfollowedIds: readonly string[];
  newMutuals: readonly InteractionProfile[];
}>;

export function diffFollowGraphs(
  previous: FollowGraphSnapshot,
  current: FollowGraphSnapshot,
): FollowGraphDiff {
  const prevFollowerIds = new Set(previous.followers.map((p) => p.userId));
  const currFollowerIds = new Set(current.followers.map((p) => p.userId));
  const prevFollowingIds = new Set(previous.following.map((p) => p.userId));
  const currFollowingIds = new Set(current.following.map((p) => p.userId));

  const prevMutualIds = summarizeFollowGraph(previous).mutualIds;
  const currSummary = summarizeFollowGraph(current);

  const gainedFollowers = current.followers.filter((p) => !prevFollowerIds.has(p.userId));
  const lostFollowerIds = previous.followers.filter((p) => !currFollowerIds.has(p.userId)).map((p) => p.userId);
  const newlyFollowed = current.following.filter((p) => !prevFollowingIds.has(p.userId));
  const unfollowedIds = previous.following.filter((p) => !currFollowingIds.has(p.userId)).map((p) => p.userId);
  const newMutuals = currSummary.mutuals.filter((p) => !prevMutualIds.has(p.userId));

  return Object.freeze({
    gainedFollowers: Object.freeze(gainedFollowers),
    lostFollowerIds: Object.freeze(lostFollowerIds),
    newlyFollowed: Object.freeze(newlyFollowed),
    unfollowedIds: Object.freeze(unfollowedIds),
    newMutuals: Object.freeze(newMutuals),
  });
}

export function formatReadingCircleMarkdown(
  graph: FollowGraphSnapshot,
  locale: Locale,
  siteOrigin = "https://no-wave.org",
): string {
  const isEn = locale === "en";
  const prefix = locale === "zh-CN" ? "" : `/${locale}`;
  const summary = summarizeFollowGraph(graph);
  const lines: string[] = [
    `# ${isEn ? "No Wave Reading Circle" : "无浪潮关注与互关名单"}`,
    "",
    `## ${isEn ? `Mutual Follows (${summary.mutuals.length})` : `互相关注（${summary.mutuals.length}）`}`,
    "",
  ];

  if (summary.mutuals.length === 0) {
    lines.push(isEn ? "_None yet._" : "_暂无。_");
  } else {
    for (const p of summary.mutuals) {
      lines.push(`- [${p.displayName || p.userId}](${siteOrigin}${prefix}/authors/${encodeURIComponent(p.userId)})${p.bio ? ` — ${p.bio}` : ""}`);
    }
  }

  lines.push("");
  lines.push(`## ${isEn ? `Following (${graph.following.length})` : `我关注的人（${graph.following.length}）`}`);
  lines.push("");

  if (graph.following.length === 0) {
    lines.push(isEn ? "_None yet._" : "_暂无。_");
  } else {
    for (const p of graph.following) {
      lines.push(`- [${p.displayName || p.userId}](${siteOrigin}${prefix}/authors/${encodeURIComponent(p.userId)})`);
    }
  }

  return lines.join("\n") + "\n";
}
