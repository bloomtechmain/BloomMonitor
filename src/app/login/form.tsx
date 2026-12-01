"use client";

import { useActionState } from "react";
import { login, type LoginState } from "./actions";

const input =
  "w-full rounded-sm border border-line bg-panel px-3 py-2 text-[14px] outline-none focus:border-accent focus:ring-2 focus:ring-accent/20";

export function LoginForm({ next }: { next: string }) {
  const [state, action, pending] = useActionState<LoginState, FormData>(login, {});

  return (
    <form action={action} className="space-y-4">
      <input type="hidden" name="next" value={next} />
      <label className="block">
        <span className="mb-1 block text-[13px] font-medium">Username</span>
        <input name="user" autoComplete="username" required autoFocus className={input} />
      </label>
      <label className="block">
        <span className="mb-1 block text-[13px] font-medium">Password</span>
        <input name="password" type="password" autoComplete="current-password" required className={input} />
      </label>
      {state.error && (
        <p role="alert" className="rounded-sm border border-bad/40 bg-bad/10 px-3 py-2 text-[13px] text-bad">
          {state.error}
        </p>
      )}
      <button
        type="submit"
        disabled={pending}
        className="w-full rounded-sm bg-accent px-3 py-2 text-[14px] font-medium text-white hover:opacity-90 disabled:cursor-wait disabled:opacity-60"
      >
        {pending ? "Signing in..." : "Sign in"}
      </button>
    </form>
  );
}
