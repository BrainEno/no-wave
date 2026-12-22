import type { HeadersFunction, LinksFunction, LoaderFunctionArgs, MetaFunction } from "react-router";
import devGalleryCssUrl from "../../../../packages/web-ui/src/components/dev/component-gallery.css?url";
import moderationCssUrl from "../../../../packages/web-ui/src/components/moderation/moderation.css?url";
import { ComponentGallery } from "@/components/dev/component-gallery.tsx";

import {
  DEV_GALLERY_HEADERS,
  assertDevGalleryAccess,
} from "../lib/dev-gallery-guard.ts";

export const links: LinksFunction = () => [
  { rel: "stylesheet", href: devGalleryCssUrl },
  { rel: "stylesheet", href: moderationCssUrl },
];

export const meta: MetaFunction = () => [
  { title: "Component Gallery (Dev) · No Wave" },
  { name: "robots", content: "noindex, nofollow" },
];

export const headers: HeadersFunction = () => ({ ...DEV_GALLERY_HEADERS });

export async function loader({ request }: LoaderFunctionArgs) {
  assertDevGalleryAccess();
  const url = new URL(request.url);
  const initialLocale = url.searchParams.get("lang") === "en" ? "en" : "zh-CN";
  return { initialLocale };
}

export default function DevComponentsRoute() {
  return <ComponentGallery />;
}
