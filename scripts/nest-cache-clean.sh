#!/usr/bin/env bash
# scripts/nest-cache-clean.sh
#
# Weekly cache hygiene: npm (root + claude), uv/pip, apt, journal cap,
# dangling docker images. Safe-only — caches rebuild themselves; never
# touches data, volumes, or images in use. Run by nest-cache-clean.timer (root).

set -u

before=$(df --output=used -BM / | tail -1 | tr -dc '0-9')

npm cache clean --force 2>/dev/null
sudo -u claude npm cache clean --force 2>/dev/null
sudo -u claude uv cache clean 2>/dev/null
sudo -u claude pip cache purge 2>/dev/null
apt-get clean
journalctl --vacuum-size=250M 2>&1 | tail -1
# dangling only — unattended runs must not remove images a stopped stack still wants
docker image prune -f 2>&1 | tail -1

after=$(df --output=used -BM / | tail -1 | tr -dc '0-9')
echo "nest-cache-clean: freed $((before - after))M, disk now $(df --output=pcent / | tail -1 | tr -d ' ') used"
