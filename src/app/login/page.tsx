import type { Metadata } from "next";
import { Suspense } from "react";
import { safeNext } from "@/lib/session";
import { LoginForm } from "./form";

export const metadata: Metadata = { title: "Sign in · BloomMonitor" };

// Reads ?next= so the user returns to the page they asked for.
async function Form({ searchParams }: { searchParams: PageProps<"/login">["searchParams"] }) {
  const next = (await searchParams).next;
  return <LoginForm next={safeNext(typeof next === "string" ? next : null)} />;
}

export default function LoginPage({ searchParams }: PageProps<"/login">) {
  return (
    <div className="flex min-h-screen w-full items-center justify-center bg-side px-4">
      <div className="w-full max-w-sm">
        <div className="mb-6 text-center">
          <div className="text-[22px] font-semibold tracking-tight text-white">BloomMonitor</div>
          <div className="mt-1 text-[13px] text-side-fg">AWS inventory, cost and load monitoring</div>
        </div>
        <div className="rounded-md border border-line bg-panel p-6 shadow-lg">
          <h1 className="mb-4 text-[16px] font-semibold">Sign in</h1>
          <Suspense fallback={<div className="h-[230px]" />}>
            <Form searchParams={searchParams} />
          </Suspense>
        </div>
      </div>
    </div>
  );
}
