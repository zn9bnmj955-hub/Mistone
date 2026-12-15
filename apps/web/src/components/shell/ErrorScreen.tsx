import Link from "next/link";
import type { ReactNode } from "react";
import { LogoMark, Wordmark } from "@orgasport/ui";
import { ButtonLink } from "@/components/ui/Button";
import { errorPages } from "@/i18n/fr/errorPages";

/**
 * Shared layout of the 404 and error pages: logo, short message, and the
 * two ways out that matter on match day (home, find my draw). Usable from
 * Server and Client Components (no hook, no browser API).
 */
export function ErrorScreen({
  code,
  heading,
  text,
  action,
}: {
  code?: string;
  heading: string;
  text: string;
  /** Extra first button (e.g. "Réessayer" on the error page). */
  action?: ReactNode;
}) {
  return (
    <div className="mx-auto grid min-h-dvh max-w-lg grid-rows-[auto_1fr] px-4">
      <header className="flex items-center py-4">
        <Link href="/" className="flex items-center gap-2 text-ink">
          <LogoMark size={26} />
          <Wordmark className="text-xl" />
        </Link>
      </header>
      <main id="contenu" className="grid content-center gap-4 pb-16">
        {code ? (
          <p className="display text-6xl text-accent" aria-hidden="true">
            {code}
          </p>
        ) : null}
        <h1 className="display text-4xl text-ink">{heading}</h1>
        <p className="text-ink-soft">{text}</p>
        <div className="mt-2 grid gap-3">
          {action}
          <ButtonLink href="/" variant={action ? "outline" : "primary"}>
            {errorPages.home}
          </ButtonLink>
          <ButtonLink href="/tirage" variant={action ? "ghost" : "outline"}>
            {errorPages.findDraw}
          </ButtonLink>
        </div>
      </main>
    </div>
  );
}
