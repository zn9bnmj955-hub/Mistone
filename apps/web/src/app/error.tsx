"use client"; // Error boundaries must be Client Components.

import { Button } from "@/components/ui/Button";
import { ErrorScreen } from "@/components/shell/ErrorScreen";
import { errorPages as m } from "@/i18n/fr/errorPages";

// The technical message is never shown (it is logged on the server).
export default function ErrorPage({ retry }: { error: unknown; retry: () => void }) {
  return (
    <>
      <title>{m.error.title}</title>
      <ErrorScreen
        heading={m.error.heading}
        text={m.error.text}
        action={<Button onClick={() => retry()}>{m.error.retry}</Button>}
      />
    </>
  );
}
