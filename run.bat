@echo off
REM Start Simple Mailer on Windows. First run creates a virtual environment.
cd /d "%~dp0"
if not exist .venv (
  python -m venv .venv
  .venv\Scripts\pip install -r requirements.txt
)
.venv\Scripts\python app.py
