import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import ErrorPage from "@/app/error";
import GlobalError from "@/app/global-error";
import NotFound from "@/app/not-found";

const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;|&#39;/g, "'").replace(/\s+/g, " ");
const secret = new Error("relation \"players_private\" does not exist");
const noop = () => {};

describe("error pages in French", () => {
  it("404: French heading, links to home and to « Retrouver mon tirage »", () => {
    const html = renderToStaticMarkup(createElement(NotFound));
    expect(text(html)).toContain("Cette page n'existe pas");
    expect(html).toContain('href="/"');
    expect(html).toContain('href="/tirage"');
    expect(html).toMatch(/<h1[^>]*>/);
  });

  it("error: « Réessayer » button, never the technical message", () => {
    const html = renderToStaticMarkup(createElement(ErrorPage, { error: secret, retry: noop }));
    expect(text(html)).toContain("Un problème est survenu");
    expect(html).toMatch(/<button[^>]*>Réessayer<\/button>/);
    expect(html).toContain('href="/"');
    expect(html).not.toContain("players_private");
  });

  it("global error: its own French document, never the technical message", () => {
    const html = renderToStaticMarkup(createElement(GlobalError, { error: secret, retry: noop }));
    expect(html).toMatch(/^<html lang="fr">/);
    expect(html).toContain("<body");
    expect(html).toMatch(/<button[^>]*>Réessayer<\/button>/);
    expect(html).not.toContain("players_private");
  });
});
