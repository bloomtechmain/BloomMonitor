// The standalone server does not include static assets; copy them next to server.js.
import fs from "node:fs";
fs.cpSync(".next/static", ".next/standalone/.next/static", { recursive: true });
// The Accounts page offers the IAM template for download.
fs.cpSync("iam", ".next/standalone/iam", { recursive: true });
if (fs.existsSync("public")) fs.cpSync("public", ".next/standalone/public", { recursive: true });
