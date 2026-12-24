import { publicContentSource } from "../lib/runtime.ts";
import { data, useLoaderData } from "react-router";
import type {
  HeadersFunction,
  LoaderFunctionArgs,
  MetaFunction,
} from "react-router";
import { authorMetadata } from "@/lib/content.ts";
import { authorFeedLinks } from "@/lib/syndication/author-feed.ts";
import { loadAuthorPage } from "@/lib/public-pages.ts";
import { parsePage, parseWorkType } from "@/lib/work-types.ts";
import { AuthorPageView } from "@/components/public/author-view.tsx";
import { PUBLIC_PAGE_HEADERS } from "../lib/http-policy.ts";
import { entityNotFound, upstreamUnavailable } from "../lib/loader-errors.ts";
import { localeFor } from "../lib/locale.ts";
import {
  metaDescriptors,
  siteUrlFromMatches,
  titleWithSite,
} from "../lib/meta.ts";

/**
 * Public author profile for `/authors/:username` and `/en/authors/:username`.
 *
 * An unknown author is a hard 404 thrown from the loader: the status must be
 * decided before any HTML is committed, or a search engine would index a soft
 * 404. The two API calls (author, then their works) are sequential because the
 * second is meaningless without the first.
 */
export async function loader({ request, params, url }: LoaderFunctionArgs) {
  const locale = localeFor(url);

  let author;
  try {
    author = await publicContentSource(request).getPublicAuthor(
      params.username ?? "",
      locale,
    );
  } catch (error: unknown) {
    throw upstreamUnavailable(error);
  }
  // Thrown outside the try block on purpose: a 404 must reach the boundary as a
  // 404, not be re-labelled as an upstream failure.
  if (!author) throw entityNotFound("author-not-found");

  try {
    return await loadAuthorPage(
      {
        locale,
        author,
        page: parsePage(url.searchParams.get("page") ?? undefined),
        type: parseWorkType(url.searchParams.get("type") ?? undefined),
      },
      publicContentSource(request),
    );
  } catch (error: unknown) {
    throw upstreamUnavailable(error);
  }
}

export const headers: HeadersFunction = () => PUBLIC_PAGE_HEADERS;

export const meta: MetaFunction<typeof loader> = ({ loaderData, matches }) => {
  if (!loaderData) return [{ title: titleWithSite(undefined) }];
  const metadata = authorMetadata(
    loaderData.author,
    siteUrlFromMatches(matches),
  );
  return [
    ...metaDescriptors(metadata),
    ...authorFeedLinks(loaderData.author, loaderData.locale).map((link) => ({
      tagName: "link" as const,
      rel: "alternate",
      type: link.type,
      title: link.title,
      href: new URL(link.href, metadata.alternates.canonical).toString(),
    })),
  ];
};

export default function AuthorRoute() {
  return <AuthorPageView {...useLoaderData<typeof loader>()} />;
}
