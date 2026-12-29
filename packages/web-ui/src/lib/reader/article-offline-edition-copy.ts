/**
 * Bilingual UI copy for the Reader Single-Work Offline Edition Exporter.
 */

import type { Locale } from "../content.ts";

export interface ArticleOfflineEditionCopy {
  readonly regionLabel: string;
  readonly toggleLabel: string;
  readonly kicker: string;
  readonly heading: string;
  readonly subtitle: string;
  readonly downloadEpub: string;
  readonly downloadHtml: string;
  readonly downloadMarkdown: string;
  readonly copyMarkdown: string;
  readonly copiedMarkdown: string;
  readonly statusEpubReady: (filename: string) => string;
  readonly statusHtmlReady: (filename: string) => string;
  readonly statusMarkdownReady: (filename: string) => string;
  readonly statusError: string;
  readonly epubLockedHint: string;
  readonly epubSignInPrompt: string;
  readonly signInLabel: string;
  readonly metaSummary: (words: number, minutes: number, footnotes: number) => string;
}

const ZH_COPY: ArticleOfflineEditionCopy = {
  regionLabel: "离线典藏与单篇导出",
  toggleLabel: "离线阅读版",
  kicker: "OFFLINE EDITION",
  heading: "离线阅读版",
  subtitle: "在本地浏览器即时排印生成，不依赖云端，适配 Kindle、Apple Books、Kobo 与 Obsidian。",
  downloadEpub: "下载 EPUB",
  downloadHtml: "打印版 HTML",
  downloadMarkdown: "下载 Markdown",
  copyMarkdown: "复制 Markdown",
  copiedMarkdown: "已复制",
  statusEpubReady: (filename) => `已生成并开始下载 EPUB 电子书：${filename}`,
  statusHtmlReady: (filename) => `已生成并开始下载打印版 HTML：${filename}`,
  statusMarkdownReady: (filename) => `已生成并开始下载 Markdown：${filename}`,
  statusError: "生成离线版本时出现异常，请稍后重试。",
  epubLockedHint: "EPUB 导出仅限会员或作者本人使用。",
  epubSignInPrompt: "登录后，作者本人或会员可导出 EPUB。",
  signInLabel: "去登录",
  metaSummary: (words, minutes, footnotes) =>
    footnotes > 0
      ? `约 ${words} 字 · ${minutes} 分钟阅读 · 含 ${footnotes} 条注释`
      : `约 ${words} 字 · ${minutes} 分钟阅读`,
};

const EN_COPY: ArticleOfflineEditionCopy = {
  regionLabel: "Offline archive and single-work export",
  toggleLabel: "Offline Edition",
  kicker: "OFFLINE EDITION",
  heading: "Offline Edition",
  subtitle: "Typeset locally in your browser for Kindle, Apple Books, Kobo, print, and Obsidian.",
  downloadEpub: "Download EPUB",
  downloadHtml: "Print HTML",
  downloadMarkdown: "Download Markdown",
  copyMarkdown: "Copy Markdown",
  copiedMarkdown: "Copied",
  statusEpubReady: (filename) => `Generated EPUB 3.3 archive: ${filename}`,
  statusHtmlReady: (filename) => `Generated print-ready HTML edition: ${filename}`,
  statusMarkdownReady: (filename) => `Generated literary Markdown file: ${filename}`,
  statusError: "Could not build the offline edition. Please try again.",
  epubLockedHint: "EPUB export is reserved for members and the author.",
  epubSignInPrompt: "Sign in as a member or the author to export EPUB.",
  signInLabel: "Sign in",
  metaSummary: (words, minutes, footnotes) =>
    footnotes > 0
      ? `${words} words · ${minutes} min read · ${footnotes} notes`
      : `${words} words · ${minutes} min read`,
};

export function articleOfflineEditionCopy(locale: Locale): ArticleOfflineEditionCopy {
  return locale === "zh-CN" ? ZH_COPY : EN_COPY;
}
