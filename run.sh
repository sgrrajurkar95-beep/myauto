#!/usr/bin/env sh
# Start Simple Mailer on macOS / Linux. First run creates a virtual environment.
cd "$(dirname "$0")"
if [ ! -d .venv ]; then
  python3 -m venv .venv
fi
.venv/bin/pip install -q -r requirements.txt
exec .venv/bin/python app.py
