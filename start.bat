@echo off
cd /d "%~dp0"
echo Ride To Us  ->  http://localhost:4400
start "" http://localhost:4400
node serve.mjs
