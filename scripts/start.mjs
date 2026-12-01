// Starts the standalone server. server.js chdirs into .next/standalone, so pin our paths first.
import path from "node:path";
process.env.BLOOM_CONFIG = path.resolve(process.env.BLOOM_CONFIG ?? "config.yaml");
process.env.BLOOM_DB = path.resolve(process.env.BLOOM_DB ?? "data/bloommonitor.db");
// The dashboard can change AWS resources, so without a password it only listens on this machine.
if (!process.env.BLOOM_PASSWORD && !process.env.HOSTNAME) {
  process.env.HOSTNAME = "127.0.0.1";
  console.log("[BloomMonitor] BLOOM_PASSWORD is not set: listening on 127.0.0.1 only.");
}
await import("../.next/standalone/server.js");
