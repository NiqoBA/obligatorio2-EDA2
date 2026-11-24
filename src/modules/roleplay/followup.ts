/**
 * A promise of future documentation / coordination («le envío…», «le enviaré…», «coordinamos…») is
 * not substance: it does not resolve a concern and it is not a factual statement about the product.
 * Word boundaries are letter-aware (Unicode): `\b` does not work after «é», so future forms such as
 * «enviaré» or «compartiré» used to slip through.
 */
const VERBS =
  "env[ií]o|enviar[eé]|enviarle|mando|mandar[eé]|comparto|compartir[eé]|compartirle|har[eé] llegar|paso|consulto|consultar[eé]|averiguo|averiguar[eé]|traigo|traer[eé]|facilit\\p{L}*|propongo enviar\\p{L}*|coordin\\p{L}*|agend\\p{L}*";

export const PROMISE = new RegExp(
  `(?<![\\p{L}\\p{N}])(le\\s+)?(${VERBS})(?![\\p{L}\\p{N}])|cuando (tenga|est[eé])|despu[eé]s le|me gustar[ií]a (enviar|facilitar|compartir)`,
  "iu",
);
