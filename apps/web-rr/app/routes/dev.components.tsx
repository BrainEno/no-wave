import {
  useLoaderData,
  type HeadersFunction,
  type LinksFunction,
  type LoaderFunctionArgs,
  type MetaFunction,
} from "react-router";
import devGalleryCssUrl from "../../../../packages/web-ui/src/components/dev/component-gallery.css?url";
import moderationCssUrl from "../../../../packages/web-ui/src/components/moderation/moderation.css?url";
import { ComponentGallery } from "@/components/dev/component-gallery.tsx";

import { assertDevGalleryAccess } from "../lib/dev-gallery-guard.ts";
import { PRIVATE_PAGE_HEADERS } from "../lib/http-policy.ts";

export const links: LinksFunction = () => [
  { rel: "stylesheet", href: devGalleryCssUrl },
  { rel: "stylesheet", href: moderationCssUrl },
];

export const meta: MetaFunction = () => [
  { title: "Component Gallery (Dev) · No Wave" },
  { name: "robots", content: "noindex, nofollow" },
];

export const headers: HeadersFunction = () => PRIVATE_PAGE_HEADERS;

export async function loader({ request }: LoaderFunctionArgs) {
  assertDevGalleryAccess();
  const url = new URL(request.url);
  const initialLocale: "en" | "zh-CN" = url.searchParams.get("lang") === "en" ? "en" : "zh-CN";
  return { initialLocale };
}

export default function DevComponentsRoute() {
  const { initialLocale } = useLoaderData<typeof loader>();
  return <ComponentGallery initialLocale={initialLocale} />;
}
