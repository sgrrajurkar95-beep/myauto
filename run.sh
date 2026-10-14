#!/usr/bin/env sh
# Start Simple Mailer on macOS / Linux. First run creates a virtual environment.
cd "$(dirname "$0")"
if [ ! -d .venv ]; then
  python3 -m venv .venv && .venv/bin/pip install -r requirements.txt
fi
exec .venv/bin/python app.py
