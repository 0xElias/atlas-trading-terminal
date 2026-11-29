@echo off
setlocal
cd /d "%~dp0"
if not exist atlas\launch.py (
  echo Diese Datei muss im entpackten atlas-pro-Ordner liegen.
  goto fail
)

set "REINSTALL=0"
set "WITH_FINBERT=0"
:parse_args
if "%~1"=="" goto after_args
if /I "%~1"=="--reinstall" set "REINSTALL=1"
if /I "%~1"=="--with-finbert" set "WITH_FINBERT=1"
shift
goto parse_args
:after_args

if "%REINSTALL%"=="0" if "%WITH_FINBERT%"=="0" (
  for %%V in ("..\.venv\Scripts\python.exe" "..\atlas-terminal\.venv\Scripts\python.exe") do (
    if exist "%%~V" (
      "%%~V" -c "import fastapi,uvicorn,pandas,numpy,yfinance,feedparser,requests,yaml,apscheduler,tzdata" >nul 2>nul
      if not errorlevel 1 (
        set "P=%%~V"
        goto launch
      )
    )
  )
)

set "P=.venv\Scripts\python.exe"

if "%REINSTALL%"=="0" if exist "%P%" if exist ".venv\.atlas-ready" (
  "%P%" -c "import fastapi,uvicorn,pandas,numpy,yfinance,feedparser,requests,yaml,apscheduler,tzdata" >nul 2>nul
  if not errorlevel 1 (
    if "%WITH_FINBERT%"=="1" goto optional
    goto launch
  )
)

if not exist "%P%" (
  where py >nul 2>nul
  if errorlevel 1 (python -m venv .venv) else (py -3 -m venv .venv)
  if errorlevel 1 goto fail
)

"%P%" -c "import sys; assert sys.version_info >= (3,10); print(sys.version)" || goto fail
"%P%" -m pip --version >nul 2>nul || goto fail

echo [1/3] Installiere Kernbibliotheken...
"%P%" -m pip install --disable-pip-version-check --no-input --only-binary=numpy,pandas -r requirements.txt
if errorlevel 1 (
  echo Verwende kompatible Paketaufloesung ohne Binaer-Fixierung...
  "%P%" -m pip install --disable-pip-version-check --no-input -r requirements.txt || goto fail
)
echo ready> .venv\.atlas-ready

:optional
if "%WITH_FINBERT%"=="0" if exist ".venv\.atlas-finbert-checked" goto launch
echo [2/3] Pruefe optionale FinBERT-Installation...
"%P%" -c "import torch, transformers" >nul 2>nul
if not errorlevel 1 (
  echo ok> .venv\.atlas-finbert-checked
  goto launch
)
"%P%" -m pip install --disable-pip-version-check --no-input --index-url https://download.pytorch.org/whl/cpu torch
if errorlevel 1 goto no_sentiment
"%P%" -m pip install --disable-pip-version-check --no-input transformers
if errorlevel 1 goto no_sentiment
echo ok> .venv\.atlas-finbert-checked
goto launch

:no_sentiment
echo WARNUNG: FinBERT konnte nicht installiert werden. Das Terminal startet trotzdem.
echo skipped> .venv\.atlas-finbert-checked

:launch
echo [3/3] Starte Atlas Terminal 3.0 unter http://localhost:8000 ...
"%P%" -m atlas.launch
if errorlevel 1 goto fail
exit /b 0

:fail
echo Start fehlgeschlagen. Bitte die Fehlermeldung oberhalb pruefen.
pause
exit /b 1
