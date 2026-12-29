import type { Locale } from "../content.ts";

export interface LiteraryFootnotesCopy {
  readonly heading: string;
  readonly countLabel: (count: number) => string;
  readonly backToText: string;
  readonly backToRef: (num: number) => string;
  readonly sidenoteLabel: (num: number) => string;
  readonly toggleExpand: string;
  readonly toggleCollapse: string;
}

const ZH_CN: LiteraryFootnotesCopy = {
  heading: "注释与边注",
  countLabel: (count) => `共 ${count} 条注释`,
  backToText: "返回正文",
  backToRef: (num) => `返回正文第 ${num} 处注记`,
  sidenoteLabel: (num) => `注释 ${num}`,
  toggleExpand: "展开全部注释",
  toggleCollapse: "收起注释",
};

const EN: LiteraryFootnotesCopy = {
  heading: "Footnotes & Sidenotes",
  countLabel: (count) => `${count} ${count === 1 ? "note" : "notes"}`,
  backToText: "Back to text",
  backToRef: (num) => `Return to footnote ${num} reference in text`,
  sidenoteLabel: (num) => `Footnote ${num}`,
  toggleExpand: "Expand notes",
  toggleCollapse: "Collapse notes",
};

export function literaryFootnotesCopy(locale: Locale): LiteraryFootnotesCopy {
  return locale === "en" ? EN : ZH_CN;
}
