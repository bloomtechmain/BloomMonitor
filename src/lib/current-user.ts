import { cookies, headers } from "next/headers";
import { authEnabled, readBasicAuth, readSession, SESSION_COOKIE } from "./session";

/** The logged-in user, for the change history. "local" when login is turned off. */
export async function currentUser() {
  if (!authEnabled()) return "local";
  const session = await readSession((await cookies()).get(SESSION_COOKIE)?.value);
  return session ?? (await readBasicAuth((await headers()).get("authorization"))) ?? "unknown";
}
