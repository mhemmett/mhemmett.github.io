#!/usr/bin/env bash
# Gated replacement for `vaultnotes sync`: mirror vault → notes/, refresh RAG files,
# build notes.html, then encrypt + patch with gate.mjs. Does NOT commit or push.
# Do not run plain `vaultnotes sync` on this repo: it would commit an unpatched notes.html.
set -euo pipefail
REPO="$(cd "$(dirname "$0")/.." && pwd)"
VN_PY="${VN_PY:-$HOME/.local/pipx/venvs/vaultnotes/bin/python}"

"$VN_PY" - <<'EOF'
from vaultnotes import config as c, sync, build, rag
cfg = c.load()
errs = c.validate(cfg)
if errs:
    raise SystemExit("config error: " + "; ".join(errs))
for proj, files in sync.sync_all(cfg).items():
    print(f"  {proj}: {len(files)} files")
if cfg.rag.enabled:
    rag.enable(cfg, cfg.local_clone)
build.build(cfg, cfg.local_clone)
print("  notes.html built")
EOF

cd "$REPO"
node gate/gate.mjs seal "$@"
echo
echo "Sealed. Review with 'git status', then commit and push yourself."
