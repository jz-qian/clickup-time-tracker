#!/usr/bin/env bash
# One-step setup for development, including on Apple Silicon (M1/M2/M3/M4) Macs.
#
# Run from the repository root:  ./scripts/setup.sh
#
# It checks that Node and Python run natively on this machine's chip (not
# under Rosetta, which happens with an Intel-era Homebrew in /usr/local),
# then (re)creates .venv and frontend/node_modules when they were built for
# a different chip, e.g. copied over from an Intel Mac.
set -euo pipefail

cd "$(dirname "$0")/.."

fail() { echo "ERROR: $*" >&2; exit 1; }
note() { echo "==> $*"; }

machine="$(uname -m)"
note "This machine: $(uname -s) $machine"

if [ "$(uname -s)" = "Darwin" ]; then
  # 1 means this shell itself is running under Rosetta (Intel emulation)
  if [ "$(sysctl -in sysctl.proc_translated 2>/dev/null || echo 0)" = "1" ]; then
    fail "This terminal is running under Rosetta. Open Terminal without \"Open using Rosetta\" (Get Info on Terminal.app) and run this again."
  fi
  if [ "$machine" = "arm64" ] && [ ! -x /opt/homebrew/bin/brew ] && [ -x /usr/local/bin/brew ]; then
    echo "WARNING: only the Intel Homebrew (/usr/local) is installed. Install Apple Silicon Homebrew (it lives in /opt/homebrew) and use its node and python."
  fi
fi

# --- Node --------------------------------------------------------------
command -v node >/dev/null || fail "node is not installed. Install Node.js 20.19+ or 22.12+ (e.g. 'brew install node')."
node_arch="$(node -p 'process.arch')"
want_node_arch="$machine"
[ "$machine" = "x86_64" ] && want_node_arch="x64"
[ "$machine" = "aarch64" ] && want_node_arch="arm64"
if [ "$node_arch" != "$want_node_arch" ]; then
  fail "node ($(command -v node)) is built for $node_arch, but this machine is $machine. Install a native Node.js (on Apple Silicon: /opt/homebrew/bin/node) and run this again."
fi
note "Node $(node --version) ($node_arch)"

# --- Python ------------------------------------------------------------
PYTHON="${PYTHON:-python3}"
command -v "$PYTHON" >/dev/null || fail "python3 is not installed. Install Python 3.10+ (e.g. 'brew install python')."
py_version="$("$PYTHON" -c 'import sys; print(sys.version_info.major, sys.version_info.minor)')"
read -r py_major py_minor <<< "$py_version"
if [ "$py_major" -ne 3 ] || [ "$py_minor" -lt 10 ]; then
  for candidate in python3.15 python3.14 python3.13 python3.12 python3.11 python3.10; do
    if command -v "$candidate" >/dev/null; then
      candidate_version="$("$candidate" -c 'import sys; print(sys.version_info.major, sys.version_info.minor)')"
      read -r candidate_major candidate_minor <<< "$candidate_version"
      if [ "$candidate_major" -eq 3 ] && [ "$candidate_minor" -ge 10 ]; then
        PYTHON="$candidate"
        py_major="$candidate_major"
        py_minor="$candidate_minor"
        break
      fi
    fi
  done
fi
if [ "$py_major" -ne 3 ] || [ "$py_minor" -lt 10 ]; then
  fail "Python 3.10+ is required; found $("$PYTHON" --version 2>&1). Set PYTHON to an installed Python 3.10+ executable."
fi
py_arch="$("$PYTHON" -c 'import platform; print(platform.machine())')"
if [ "$py_arch" != "$machine" ]; then
  fail "$PYTHON is built for $py_arch, but this machine is $machine. Install a native Python (on Apple Silicon: /opt/homebrew/bin/python3) and run this again."
fi
note "Python $("$PYTHON" --version 2>&1 | cut -d' ' -f2) ($py_arch)"

# Recreate .venv if it was made for another chip, an unsupported version, or a missing Python
if [ -x .venv/bin/python ]; then
  venv_arch="$(.venv/bin/python -c 'import platform; print(platform.machine())' 2>/dev/null || echo broken)"
  venv_version="$(.venv/bin/python -c 'import sys; print(sys.version_info.major, sys.version_info.minor)' 2>/dev/null || echo '0 0')"
  read -r venv_major venv_minor <<< "$venv_version"
  if [ "$venv_arch" != "$machine" ] || [ "$venv_major" -ne 3 ] || [ "$venv_minor" -lt 10 ]; then
    note "Removing .venv (Python $venv_major.$venv_minor, $venv_arch)"
    rm -rf .venv
  fi
fi
if [ ! -x .venv/bin/python ]; then
  note "Creating .venv"
  "$PYTHON" -m venv .venv
fi
.venv/bin/python -m pip install --quiet --upgrade pip
.venv/bin/python -m pip install --quiet -r requirements.txt
note "Backend dependencies installed"

# --- Frontend ----------------------------------------------------------
# node_modules copied from another chip has the wrong native bundler binary
if [ -d frontend/node_modules ] && ! (cd frontend && node -e "require('rolldown')" >/dev/null 2>&1); then
  note "Removing frontend/node_modules (built for another chip)"
  rm -rf frontend/node_modules
fi
(cd frontend && npm ci)
note "Frontend dependencies installed"

echo
echo "Done. Start the backend:   source .venv/bin/activate && python -m uvicorn app.main:app --reload --host 127.0.0.1 --port 8000"
echo "Start the frontend:        npm run dev"
