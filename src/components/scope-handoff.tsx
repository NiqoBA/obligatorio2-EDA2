"use client";

import { useEffect, useRef, useTransition } from "react";

/** Stores the product × market (server action, validated) and continues to `to`. Runs once. */
export function ScopeHandoff({
  productId,
  marketId,
  to,
  action,
}: {
  productId: string;
  marketId: string;
  to: string;
  action: (fd: FormData) => Promise<void>;
}) {
  const [, start] = useTransition();
  const done = useRef(false);
  useEffect(() => {
    if (done.current) return;
    done.current = true;
    const fd = new FormData();
    fd.set("scope", `${productId}:${marketId}`);
    fd.set("to", to);
    start(() => action(fd));
  }, [productId, marketId, to, action]);
  return (
    <noscript>
      <form action={action as never} method="post">
        <input type="hidden" name="scope" value={`${productId}:${marketId}`} />
        <input type="hidden" name="to" value={to} />
        <button type="submit">Continuar</button>
      </form>
    </noscript>
  );
}
