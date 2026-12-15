import type { Metadata } from "next";
import { ErrorScreen } from "@/components/shell/ErrorScreen";
import { getMessages } from "@/i18n";

export const metadata: Metadata = { title: getMessages().errorPages.notFound.title };

// Root 404: unknown addresses and notFound() calls of every route group
// (one root layout, so no per-group not-found is needed).
// The /c/... terrain pages keep their own light HTML 404.
export default function NotFound() {
  const m = getMessages().errorPages.notFound;
  return <ErrorScreen code="404" heading={m.heading} text={m.text} />;
}
