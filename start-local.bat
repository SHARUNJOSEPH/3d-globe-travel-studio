@echo off
cd /d "%~dp0"
echo Starting 3D Globe Travel Studio locally...
where node >nul 2>nul
if %ERRORLEVEL%==0 (
  start "" http://localhost:8080
  node server.js
  goto :eof
)
where python >nul 2>nul
if %ERRORLEVEL%==0 (
  start "" http://localhost:8080/standalone/3D-Globe-Travel-Studio.html
  python -m http.server 8080 --bind 127.0.0.1
  goto :eof
)
echo Opening standalone HTML directly...
start "" "%~dp0standalone\3D-Globe-Travel-Studio.html"
