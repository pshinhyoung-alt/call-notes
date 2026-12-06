@echo off
rem Drag audio files or a folder onto this file to transcribe them on this PC.
rem Output: a folder next to the audio files (see pc_transcribe.py). Keep this file ASCII-only.
chcp 65001 >nul
cd /d "%~dp0"
python "%~dp0pc_transcribe.py" %*
echo.
pause
