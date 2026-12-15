/**
 * Error pages (404, unexpected error). Kept in their own file because
 * error.tsx and global-error.tsx are Client Components: they import this
 * small object directly instead of the whole dictionary.
 */
export const errorPages = {
  notFound: {
    title: "Page introuvable",
    heading: "Cette page n'existe pas",
    text: "L'adresse est peut-être mal tapée, ou la page a été déplacée. Pour un concours, tapez son code à 4 caractères dans « Retrouver mon tirage ».",
  },
  error: {
    title: "Erreur",
    heading: "Un problème est survenu",
    text: "La page n'a pas pu s'afficher. Réessayez : si le problème continue, revenez à l'accueil.",
    retry: "Réessayer",
  },
  home: "Accueil",
  findDraw: "Retrouver mon tirage",
} as const;
