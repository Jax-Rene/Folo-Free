$ErrorActionPreference = 'Stop'
$work = Join-Path ([System.IO.Path]::GetTempPath()) ('FoloUpdate-' + [Guid]::NewGuid().ToString('N'))
$signer = Join-Path $work 'signer'
$old = Join-Path $work 'Reader Before'
$new = Join-Path $work 'Reader After'
$feed = Join-Path $work 'feed'
$oldApp = Join-Path $old 'FoloQA.exe'
$newApp = Join-Path $new 'FoloQA.exe'
$project = 'apps/native-desktop/windows/FoloQA.csproj'
$common = @('publish', $project, '-c', 'Release', '-r', 'win-x64', '--self-contained', 'true',
    '-p:PublishSingleFile=true', '-p:IncludeNativeLibrariesForSelfExtract=true',
    '-p:EnableCompressionInSingleFile=true', '-p:DebugType=None', '-p:TreatWarningsAsErrors=true')
New-Item -ItemType Directory -Path $work | Out-Null
try {
    node apps/native-desktop/tests/create-signer.mjs $signer
    if ($LASTEXITCODE) { throw 'fixture key generation failed' }
    $env:FOLO_DESKTOP_PUBLIC_KEY = Get-Content -Raw (Join-Path $signer 'public.txt')
    $env:FOLO_DESKTOP_SIGNING_KEY_FILE = Join-Path $signer 'private.pem'
    dotnet @common '-p:AssemblyVersion=0.1.0.1' '-p:FileVersion=0.1.0.1' '-p:Version=0.1.0' '-p:DefineConstants=UPDATE_FIXTURE' -o $old
    if ($LASTEXITCODE) { throw 'prior test build failed' }
    dotnet @common -o $new
    if ($LASTEXITCODE) { throw 'candidate test build failed' }
    node apps/native-desktop/sign-release.mjs release windows-x64 $feed $newApp 0.1.1 2
    if ($LASTEXITCODE) { throw 'signing failed' }
    $packages = Join-Path $feed 'windows-x64'
    $expected = (Get-FileHash -Path $newApp -Algorithm SHA256).Hash
    $prior = (Get-FileHash -Path $oldApp -Algorithm SHA256).Hash
    if ($expected -eq $prior) { throw 'packages unexpectedly identical' }
    $process = Start-Process -FilePath $oldApp -ArgumentList @('--exercise-update', ('"' + $packages + '"')) -PassThru
    if (!$process.WaitForExit(90000) -or $process.ExitCode -ne 0) { throw 'desktop verification fixture failed' }
    if (!(Test-Path (Join-Path $packages 'downloaded'))) { throw 'no validated download' }
    $verified = $false
    for ($n = 0; $n -lt 60; $n++) {
        if ((Get-FileHash -Path $oldApp -Algorithm SHA256).Hash -eq $expected) { $verified = $true; break }
        Start-Sleep -Seconds 1
    }
    if (!$verified) { throw 'executable not replaced after exit' }
    $app = Start-Process -FilePath $oldApp -PassThru
    try {
        if (!$app.WaitForInputIdle(30000)) { throw 'new reader did not open' }
        $app.Refresh()
        if ($app.HasExited -or !$app.Responding) { throw 'new reader is unresponsive' }
    } finally { if (!$app.HasExited) { $app.Kill(); $app.WaitForExit() } }
    Write-Output 'PASS Windows authenticated check, opt-out, tampered manifest and payload, real exit replacement, SHA-256 and WPF relaunch'
} finally {
    Remove-Item Env:\FOLO_DESKTOP_SIGNING_KEY_FILE, Env:\FOLO_DESKTOP_PUBLIC_KEY -ErrorAction SilentlyContinue
    if (Test-Path -LiteralPath $work) { Remove-Item -LiteralPath $work -Force -Recurse -ErrorAction SilentlyContinue }
}
