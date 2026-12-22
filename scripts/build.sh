#!/bin/bash
set -e
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
python3 "$DIR/prepare_templates.py"
python3 "$DIR/build_precache.py"
