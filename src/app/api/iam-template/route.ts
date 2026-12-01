import fs from "node:fs";
import path from "node:path";
import type { NextRequest } from "next/server";

const TEMPLATES = {
  read: "iam/member-role.cloudformation.yaml",
  operator: "iam/member-operator-role.cloudformation.yaml",
};

/** Downloads a CloudFormation template for a member account: the read-only role, or ?role=operator. */
export async function GET(request: NextRequest) {
  const file = request.nextUrl.searchParams.get("role") === "operator" ? TEMPLATES.operator : TEMPLATES.read;
  return new Response(fs.readFileSync(path.resolve(/* turbopackIgnore: true */ process.cwd(), file), "utf8"), {
    headers: {
      "Content-Type": "application/x-yaml",
      "Content-Disposition": `attachment; filename="${path.basename(file)}"`,
    },
  });
}
