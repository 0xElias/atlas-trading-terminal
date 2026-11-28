#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

REINSTALL=0
WITH_FINBERT=0
for arg in "$@"; do
  case "$arg" in
    --reinstall) REINSTALL=1 ;;
    --with-finbert) WITH_FINBERT=1 ;;
  esac
done

SHARED_P="../atlas-terminal/.venv/bin/python"
if [ "$REINSTALL" -eq 0 ] && [ "$WITH_FINBERT" -eq 0 ] && [ -x "$SHARED_P" ]; then
  if "$SHARED_P" -c "import fastapi,uvicorn,pandas,numpy,yfinance,feedparser,requests,yaml,apscheduler,tzdata" >/dev/null 2>&1; then
    echo "Starte Atlas Terminal 3.0 unter http://localhost:8000 ..."
    exec "$SHARED_P" -m atlas.launch
  fi
fi

PYTHON=${PYTHON:-python3}
P=.venv/bin/python

if [ "$REINSTALL" -eq 0 ] && [ -x "$P" ] && [ -f .venv/.atlas-ready ]; then
  if "$P" -c "import fastapi,uvicorn,pandas,numpy,yfinance,feedparser,requests,yaml,apscheduler,tzdata" >/dev/null 2>&1; then
    if [ "$WITH_FINBERT" -eq 0 ]; then
      exec "$P" -m atlas.launch
    fi
  fi
fi

if [ ! -x "$P" ]; then
  "$PYTHON" -c 'import sys; assert sys.version_info >= (3,10), "Python 3.10+ erforderlich"'
  "$PYTHON" -m venv .venv
fi

if [ "$REINSTALL" -eq 1 ] || [ ! -f .venv/.atlas-ready ]; then
  echo "[1/3] Installiere Kernbibliotheken..."
  if ! "$P" -m pip install --disable-pip-version-check --no-input --only-binary=numpy,pandas -r requirements.txt; then
    "$P" -m pip install --disable-pip-version-check --no-input -r requirements.txt
  fi
  echo "ready" > .venv/.atlas-ready
fi

if [ "$WITH_FINBERT" -eq 1 ] || [ ! -f .venv/.atlas-finbert-checked ]; then
  echo "[2/3] Pruefe optionale FinBERT-Installation..."
  if "$P" -c "import torch, transformers" >/dev/null 2>&1; then
    echo "ok" > .venv/.atlas-finbert-checked
  else
    if [ "$(uname -s)" = "Darwin" ]; then
      TORCH_CMD=("$P" -m pip install --disable-pip-version-check --no-input torch)
    else
      TORCH_CMD=("$P" -m pip install --disable-pip-version-check --no-input --index-url https://download.pytorch.org/whl/cpu torch)
    fi
    if "${TORCH_CMD[@]}" && "$P" -m pip install --disable-pip-version-check --no-input transformers; then
      echo "ok" > .venv/.atlas-finbert-checked
    else
      echo "WARNUNG: FinBERT konnte nicht installiert werden. Das Terminal startet trotzdem."
      echo "skipped" > .venv/.atlas-finbert-checked
    fi
  fi
fi

echo "[3/3] Starte Atlas Terminal 3.0 unter http://localhost:8000 ..."
exec "$P" -m atlas.launch
