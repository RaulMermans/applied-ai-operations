#!/usr/bin/env node
import { runCorrections } from "./cli.js";

const { exitCode, output } = await runCorrections(process.argv.slice(2), process.env, process.cwd());
(exitCode === 2 ? process.stderr : process.stdout).write(`${output}\n`);
process.exitCode = exitCode;
