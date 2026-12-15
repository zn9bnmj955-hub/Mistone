"use client"; // Error boundaries must be Client Components.

import { Button } from "@/components/ui/Button";
import { ErrorScreen } from "@/components/shell/ErrorScreen";
import { errorPages as m } from "@/i18n/fr/errorPages";
import "./globals.css";

// Replaces the root layout when it fails: brings its own <html>/<body> and
// styles (theme follows the system, tokens.css handles light and dark).
export default function GlobalError({ retry }: { error: unknown; retry: () => void }) {
  return (
    <html lang="fr">
      <body className="min-h-dvh bg-bg text-ink">
        <title>{m.error.title}</title>
        <ErrorScreen
          heading={m.error.heading}
          text={m.error.text}
          action={<Button onClick={() => retry()}>{m.error.retry}</Button>}
        />
      </body>
    </html>
  );
}
