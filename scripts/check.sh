#!/bin/bash
# Checks run before every push and before every publish. The tests run on the built files.
set -euo pipefail
npm run typecheck
npm run lint
npm run build
npm test
npm pack --dry-run
