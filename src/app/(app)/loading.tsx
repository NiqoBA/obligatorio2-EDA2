/**
 * Instant navigation feedback for every page in the app shell. The sidebar stays mounted; only
 * the content area shows this discreet placeholder while the server renders the page (pages
 * are fully dynamic and per-user, so there is no cached version to show instead).
 */
export default function Loading() {
  return (
    <div
      className="mx-auto w-full max-w-7xl px-4 py-6 sm:px-8 sm:py-8"
      role="status"
      aria-live="polite"
      aria-label="Cargando"
    >
      <div className="animate-pulse motion-reduce:animate-none">
        <div className="bg-muted mb-2 h-3 w-32 rounded" />
        <div className="bg-muted mb-2 h-7 w-72 max-w-full rounded-lg" />
        <div className="bg-muted mb-8 h-4 w-96 max-w-full rounded" />
        <div className="grid gap-5 lg:grid-cols-3">
          <div className="bg-muted/70 h-40 rounded-2xl lg:col-span-2" />
          <div className="bg-muted/70 h-40 rounded-2xl" />
        </div>
        <div className="mt-5 grid gap-3 sm:grid-cols-2">
          <div className="bg-muted/60 h-24 rounded-2xl" />
          <div className="bg-muted/60 h-24 rounded-2xl" />
          <div className="bg-muted/60 h-24 rounded-2xl" />
          <div className="bg-muted/60 h-24 rounded-2xl" />
        </div>
      </div>
      <span className="sr-only">Cargando…</span>
    </div>
  );
}
