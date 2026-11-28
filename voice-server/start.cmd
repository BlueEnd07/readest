@echo off
rem Starts the voice server on http://0.0.0.0:8880 (Ctrl+C or closing the window stops it).
rem Optional settings: copy config.example.cmd to config.cmd and edit it.
cd /d "%~dp0"
if exist config.cmd call config.cmd
uv run --frozen python server.py
