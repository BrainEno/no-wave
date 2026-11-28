import { Link } from "@/lib/framework/link.tsx";
import type { ReactNode } from "react";
import { articlePath, getMessages, type ArticleView, type Locale, type WorkType } from "@/lib/content.ts";
import { dateLabel, pad } from "@/lib/format.ts";
import { pickDefaultCover } from "@/lib/covers.ts";
import { lengthLabel } from "@/lib/reading.ts";
import { articlePoemLines, articleReadingLength } from "@/lib/article-preview.ts";
import { splitHighlight, workTypes } from "@/lib/work-types.ts";
import { getUi } from "@/lib/ui-copy.ts";

/** The filter tabs: 小说 / 诗歌 / 其他文体 (ADR 0054). */
export const tabTypes: readonly WorkType[] = workTypes;

export function Highlight({ text, query }: { text: string; query?: string }) {
  if (!query?.trim()) return <>{text}</>;
  return <>{splitHighlight(text, query).map((part, index) => part.hit ? <mark key={index}>{part.text}</mark> : <span key={index}>{part.text}</span>)}</>;
}

export function TypeChip({ type, locale }: { type: WorkType; locale: Locale }) {
  return <span className="nw-gc">{getMessages(locale).workTypeLabels[type]}</span>;
}

/** 作品行：编号 · 类型 · 日期 / 标题 / 作者 · 篇幅 / 摘要（可选封面）。所有字段均来自 API 或由正文派生。 */
export function WorkRow({ article, locale, index, withCover = false, withExcerpt = true, query = "" }: {
  article: ArticleView; locale: Locale; index: number; withCover?: boolean; withExcerpt?: boolean; query?: string;
}) {
  const cover = pickDefaultCover(article.slug);
  const length = lengthLabel(articleReadingLength(article, locale), locale);
  const lines = articlePoemLines(article);
  const excerpt = article.workType === "poetry" && lines.length ? lines.join(" / ") : article.description;
  return (
    <Link className="nw-row" href={articlePath(article.slug, locale)} data-reveal="row">
      <span className="nw-m nw-rn">{pad(index)}</span>
      <span className="nw-rb">
        <span className="nw-m"><TypeChip type={article.workType} locale={locale} /> · {dateLabel(article.publishedAt, locale)}</span>
        <span className="nw-t"><Highlight text={article.title} query={query} /></span>
        <span className="nw-m">{article.author.displayName} · {length}</span>
        {withExcerpt && excerpt ? <span className="nw-rx"><Highlight text={excerpt} query={query} /></span> : null}
      </span>
      {withCover ? <img className="nw-rp" src={cover.src} alt="" width={cover.width} height={cover.height} loading="lazy" /> : null}
    </Link>
  );
}

/**
 * 页首：一个页面只有一个 h1。朱线小标 + 宋体大标题（可带意大利体外文副题）+ 一段导语。
 * 负责给浮动导航条让出上方空间（.nw-intro 自带页首留白），所以不需要外层 .nw-head。
 */
export function PageIntro({ kicker, title, latin, lede, aside }: {
  kicker?: string; title: string; latin?: string; lede?: ReactNode; aside?: ReactNode;
}) {
  return (
    <header className="nw-intro">
      {kicker ? <p className="nw-kicker">{kicker}</p> : null}
      <div className="nw-intro-row">
        <h1><span className="nw-zh">{title}</span>{latin && latin !== title ? <> <i lang="en">{latin}</i></> : null}</h1>
        {aside}
      </div>
      {lede ? <p className="nw-intro-lede">{lede}</p> : null}
    </header>
  );
}

export function SectionHeading({ zh, latin, aside, locale }: { zh: string; latin?: string; aside?: ReactNode; locale?: Locale }) {
  const showLatin = locale === "en";
  return (
    <div className="nw-h2">
      <h2>
        <span className="nw-zh">{zh}</span>
        {showLatin && latin && latin !== zh ? <> <i>{latin}</i></> : null}
      </h2>
      {aside}
    </div>
  );
}

/**
 * 空状态：一个页面或一个分区没有内容时的那句话。
 *
 * 标题层级由调用方决定，因为空状态可能出现在两个位置：紧跟页首 h1 之后
 * （此时它是 h2），或者出现在一个已经有 h2 的分区里（此时它是 h3）。层级
 * 跳级会让读屏用户以为漏读了一段，所以这里不写死一个级别。
 */
export function EmptyState({ title, body, href, action, level = 2 }: { title: string; body: string; href?: string; action?: string; level?: 2 | 3 }) {
  const Heading = level === 3 ? "h3" : "h2";
  return (
    <div className="nw-stb" role="status">
      <div className="nw-big" aria-hidden="true">—</div>
      <Heading>{title}</Heading>
      <p>{body}</p>
      {href && action ? <Link className="nw-btn nw-sec" href={href}>{action} →</Link> : null}
    </div>
  );
}

export function hrefWith(base: string, params: Record<string, string | number | null | undefined>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) if (value !== null && value !== undefined && value !== "" && !(key === "page" && value === 1)) search.set(key, String(value));
  const text = search.toString();
  return text ? `${base}?${text}` : base;
}

export function TypeTabs({ locale, base, current, params = {} }: { locale: Locale; base: string; current: WorkType | null; params?: Record<string, string | null | undefined> }) {
  const ui = getUi(locale);
  const labels = getMessages(locale).workTypeLabels;
  return (
    <nav className="nw-tabs" aria-label={ui.archive.typeLabel}>
      <Link href={hrefWith(base, { ...params, type: null })} aria-current={current === null ? "true" : undefined}>{ui.archive.all}</Link>
      {tabTypes.map((type) => <Link key={type} href={hrefWith(base, { ...params, type })} aria-current={current === type ? "true" : undefined}>{labels[type]}</Link>)}
    </nav>
  );
}

export function Pager({ locale, page, hasNextPage, hrefFor }: { locale: Locale; page: number; hasNextPage: boolean; hrefFor: (page: number) => string }) {
  const ui = getUi(locale);
  if (page === 1 && !hasNextPage) return null;
  return (
    <nav className="nw-pg" aria-label={ui.pager.label}>
      {page > 1 ? <Link href={hrefFor(page - 1)} rel="prev">← {ui.pager.prev}</Link> : <span />}
      <span className="nw-m">{ui.pager.page(page)}</span>
      {hasNextPage ? <Link href={hrefFor(page + 1)} rel="next">{ui.pager.next} →</Link> : <span />}
    </nav>
  );
}
