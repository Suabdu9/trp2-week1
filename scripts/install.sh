#!/usr/bin/env bash
# One command: install the pinned Pi version and the Copperline router plugin into it.
#   ./scripts/install.sh
# Installs @earendil-works/pi-coding-agent@1.9.1 globally, builds the plugin, and registers the
# plugin directory with `pi install` (Pi then loads plugin/src/index.ts at every start).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PI_VERSION="1.9.1"
npm install -g --ignore-scripts "@earendil-works/pi-coding-agent@${PI_VERSION}"
( cd "$ROOT/plugin" && npm ci --ignore-scripts && npm run build && npm test )
pi install "$ROOT/plugin"
echo "Installed Pi $(pi --version | tail -1) with the Copperline router."
echo "Start routed:  pi --model copperline/auto      Routing off inside Pi:  /route off"
