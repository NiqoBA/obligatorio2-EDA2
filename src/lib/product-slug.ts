/** Catalog slug of a product name (client-safe: the Asistente preview uses the same rule as the server). */
export function productSlug(name: string): string {
  return (
    name
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60)
      .replace(/-+$/g, "") || "producto"
  );
}

/** Same product = same slug or same name (case-insensitive) inside the organization. */
export function isSameProduct(a: { name: string; slug?: string }, b: { name: string; slug?: string }) {
  return (a.slug ?? productSlug(a.name)) === (b.slug ?? productSlug(b.name)) || a.name.trim().toLowerCase() === b.name.trim().toLowerCase();
}
