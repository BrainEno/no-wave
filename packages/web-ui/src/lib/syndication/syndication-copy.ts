import type { Locale } from "../content.ts";

export type SyndicationCopy = {
  heading: string;
  subheading: string;
  atomLabel: string;
  rssLabel: string;
  copyFeedUrl: string;
  copiedFeedUrl: string;
  copyFailed: string;
  downloadOpml: string;
  opmlDownloaded: string;
  readerHint: string;
  ariaRegion: string;
};

const ZH_COPY: SyndicationCopy = {
  heading: "订阅这位作者",
  subheading: "使用任意 RSS / Atom 阅读器追踪新作更新",
  atomLabel: "Atom 订阅源",
  rssLabel: "RSS 订阅源",
  copyFeedUrl: "复制订阅地址",
  copiedFeedUrl: "已复制订阅地址",
  copyFailed: "当前环境无法写入剪贴板，请右键复制链接。",
  downloadOpml: "导出 OPML",
  opmlDownloaded: "已导出 OPML 订阅文件",
  readerHint: "支持 NetNewsWire、Feedly、Inoreader、Reeder 等标准阅读器。",
  ariaRegion: "作者订阅与聚合工具栏",
};

const EN_COPY: SyndicationCopy = {
  heading: "Subscribe to this author",
  subheading: "Follow new published works in any RSS or Atom reader",
  atomLabel: "Atom Feed",
  rssLabel: "RSS Feed",
  copyFeedUrl: "Copy feed URL",
  copiedFeedUrl: "Feed URL copied",
  copyFailed: "Clipboard unavailable; right-click a feed link to copy its URL.",
  downloadOpml: "Export OPML",
  opmlDownloaded: "OPML subscription file downloaded",
  readerHint:
    "Compatible with NetNewsWire, Feedly, Inoreader, Reeder, and standard feed readers.",
  ariaRegion: "Author syndication and feed tools",
};

export function getSyndicationCopy(locale: Locale): SyndicationCopy {
  return locale === "en" ? EN_COPY : ZH_COPY;
}
