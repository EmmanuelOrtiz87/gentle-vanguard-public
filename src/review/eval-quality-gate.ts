#!/usr/bin/env node
import { pathToFileURL } from 'node:url';
import { main } from './eval-runner.js';

// The optional startup step uses --suite=<name>. Share parsing, scoring and exit codes.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
