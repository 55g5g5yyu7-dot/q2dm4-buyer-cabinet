#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "$0")/.."
dest=${1:-dist}
install -d "$dest"/{assets,materials,api,seller}
install -m 0644 index.html .htaccess "$dest/"
install -m 0644 assets/{app.mjs,model.mjs,seller.mjs,style.css} "$dest/assets/"
install -m 0644 materials/{order.json,invoice-demo.pdf} "$dest/materials/"
install -m 0644 api/index.php "$dest/api/"
install -m 0644 seller/index.html "$dest/seller/"
