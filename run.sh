#!/bin/bash
# Para Book — Standalone Offline Ebook Reader PWA Server
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$DIR"

PORT="${1:-8080}"
echo "=========================================================="
echo "  📖 Para Book (Offline Ebook Reader PWA)"
echo "=========================================================="
echo "  URL: http://localhost:${PORT}"
echo "  (초기 1회 접속 후 서비스 워커가 캐싱되어 오프라인에서도 실행됩니다)"
echo "=========================================================="

python3 -u serve_offline.py "$PORT"
