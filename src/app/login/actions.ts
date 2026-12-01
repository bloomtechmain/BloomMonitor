"use server";

import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { checkCredentials, createSession, safeNext, SESSION_COOKIE, SESSION_HOURS } from "@/lib/session";

export interface LoginState {
  error?: string;
}

export async function login(_prev: LoginState, form: FormData): Promise<LoginState> {
  const user = String(form.get("user") ?? "").trim();
  const password = String(form.get("password") ?? "");

  if (!(await checkCredentials(user, password))) {
    // Slow down password guessing.
    await new Promise((r) => setTimeout(r, 800));
    return { error: "Wrong username or password." };
  }

  // Behind nginx/Cloudflare the site is HTTPS; plain http only when opened directly on the PC.
  const https = (await headers()).get("x-forwarded-proto") === "https";
  (await cookies()).set(SESSION_COOKIE, await createSession(user), {
    httpOnly: true,
    secure: https,
    sameSite: "lax",
    path: "/",
    maxAge: SESSION_HOURS * 3600,
  });
  redirect(safeNext(String(form.get("next") ?? "")));
}

export async function logout() {
  (await cookies()).delete(SESSION_COOKIE);
  redirect("/login");
}
