#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "$0")/.."
dest=${1:-dist}
install -d "$dest"/{assets,materials}
install -m 0644 index.html .htaccess "$dest/"
install -m 0644 assets/{app.mjs,model.mjs,style.css} "$dest/assets/"
install -m 0644 materials/{order.json,invoice-demo.pdf} "$dest/materials/"
