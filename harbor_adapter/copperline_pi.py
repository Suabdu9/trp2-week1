"""Harbor agent adapter: Harbor's own Pi agent plus the Copperline router plugin.

Harbor 0.28.0 ships `harbor.agents.installed.pi.Pi`, which installs Pi in the task container and
runs `pi --print --mode json` with its session saved under /logs/agent/pi/sessions. This subclass
changes one thing: after Harbor installs Pi, it copies the plugin bundle and the policy file into
the container and places the bundle in the agent user's global Pi extensions folder
(~/.pi/agent/extensions/), which Pi loads at startup. Everything else (how Pi is started, how the
prompt is passed, how usage is read back) is Harbor's code, unchanged.

Use it with:  harbor run --agent harbor_adapter.copperline_pi:CopperlinePi ...
The router's mode and file locations come from --ae variables (see scripts/run_config.sh):
  COPPERLINE_ROUTER_MODE=route|observe, COPPERLINE_POLICY, COPPERLINE_TRACE_DIR.
"""

from __future__ import annotations

import shlex
from pathlib import Path

from harbor.agents.installed.pi import Pi
from harbor.environments.base import BaseEnvironment

REPO = Path(__file__).resolve().parents[1]
BUNDLE = REPO / "plugin" / "dist" / "copperline-router.js"
POLICY = REPO / "policy" / "policy.yaml"
REMOTE_DIR = "/opt/copperline-router"
PINNED_PI_VERSION = "1.9.1"


class CopperlinePi(Pi):
    """Harbor's Pi agent with the Copperline router plugin installed."""

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        if not self._version:
            self._version = PINNED_PI_VERSION

    @staticmethod
    def name() -> str:  # keep Harbor's agent name so its Pi tooling still applies
        return Pi.name()

    async def install(self, environment: BaseEnvironment) -> None:
        if not BUNDLE.exists():
            raise FileNotFoundError(f"{BUNDLE} is missing: run `npm --prefix plugin run build` first")
        await super().install(environment)
        await self.exec_as_root(environment, command=f"mkdir -p {REMOTE_DIR}")
        await environment.upload_file(BUNDLE, f"{REMOTE_DIR}/copperline-router.js")
        await environment.upload_file(POLICY, f"{REMOTE_DIR}/policy.yaml")
        await self.exec_as_root(environment, command=f"chmod -R a+rX {REMOTE_DIR}")
        # Global extension location for whichever user runs the agent; Pi auto-loads it.
        await self.exec_as_agent(
            environment,
            command=(
                'mkdir -p "$HOME/.pi/agent/extensions" && '
                f"cp {shlex.quote(REMOTE_DIR)}/copperline-router.js \"$HOME/.pi/agent/extensions/copperline-router.js\" && "
                f"cp {shlex.quote(REMOTE_DIR)}/policy.yaml \"$HOME/.pi/agent/extensions/policy.yaml\" && "
                'ls -l "$HOME/.pi/agent/extensions"'
            ),
        )
