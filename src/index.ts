#!/usr/bin/env node
import { startServer } from "./server.js";
import { runCli } from "./cli.js";

const args = process.argv.slice(2);

if (args.length > 0) {
  // CLI Mode
  runCli(args).catch((err) => {
    process.stderr.write(`Fatal CLI error: ${err}\n`);
    process.exit(1);
  });
} else {
  // MCP Server Mode
  startServer().catch((err) => {
    process.stderr.write(`Fatal server error: ${err}\n`);
    process.exit(1);
  });
}
