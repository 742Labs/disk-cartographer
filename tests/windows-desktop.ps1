# Run only on an ephemeral Windows runner, at standard user integrity.
$ErrorActionPreference = 'Stop'
if ($env:RUNNER_ENVIRONMENT -ne 'github-hosted') { throw 'Requires an isolated hosted runner' }
if (!(whoami /groups /fo csv | Select-String -SimpleMatch '"S-1-16-8192"')) {
    throw 'Run the desktop test at medium integrity'
}
[Environment]::OSVersion.VersionString
$env:DC_DOCUMENTS = [Environment]::GetFolderPath('MyDocuments')
$env:WEBVIEW2_USER_DATA_FOLDER = Join-Path $env:LOCALAPPDATA ([guid]::NewGuid().ToString('N'))
$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = '--remote-debugging-port=0 --enable-unsafe-swiftshader --disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows'
$exe = Join-Path $env:LOCALAPPDATA 'Disk Cartographer\disk-cartographer.exe'
$app = Start-Process -FilePath $exe -PassThru -WindowStyle Hidden
try {
    node tests/windows-smoke.mjs
    if ($LASTEXITCODE -ne 0) { throw 'WebView2 interaction failed' }
} finally {
    if (!$app.HasExited) {
        [void]$app.CloseMainWindow()
        if (!$app.WaitForExit(10000)) { throw 'Could not close app' }
    }
}
