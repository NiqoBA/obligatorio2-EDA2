import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";

/**
 * Refreshes the Supabase session cookie on every navigation and redirects
 * anonymous visitors to /login. This is an optimistic check only: every page,
 * action and route handler re-validates the user and permissions server-side.
 */
export async function proxy(request: NextRequest) {
  // Layouts do not receive the path: forward it (path + query) for the scope selector and the
  // «no product yet» state. Always overwritten, never taken from the client.
  const forward = () => {
    const headers = new Headers(request.headers);
    const search = new URLSearchParams(request.nextUrl.search);
    search.delete("_rsc"); // client-router cache buster, not part of the page URL
    const qs = search.toString();
    headers.set("x-sg-path", `${request.nextUrl.pathname}${qs ? `?${qs}` : ""}`);
    return NextResponse.next({ request: { headers } });
  };
  let response = forward();
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!url || !key) return response;

  const supabase = createServerClient(url, key, {
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookiesToSet, headers) {
        for (const { name, value } of cookiesToSet) request.cookies.set(name, value);
        response = forward();
        for (const { name, value, options } of cookiesToSet) response.cookies.set(name, value, options);
        for (const [h, v] of Object.entries(headers ?? {})) response.headers.set(h, v);
      },
    },
  });

  const { data } = await supabase.auth.getClaims();
  const isPublic = request.nextUrl.pathname.startsWith("/login");
  if (!data?.claims && !isPublic && !request.nextUrl.pathname.startsWith("/api/")) {
    const loginUrl = request.nextUrl.clone();
    loginUrl.pathname = "/login";
    loginUrl.search = "";
    return NextResponse.redirect(loginUrl);
  }
  return response;
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)"],
};
