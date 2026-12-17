# Disposable hosted runner only. Never run this against a real Windows user profile.
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:GITHUB_REPOSITORY -ne 'Ferrsir/rivals-clipper' -or
    $env:GITHUB_EVENT_NAME -ne 'pull_request' -or $env:RC_HOSTED_RUNNER -ne 'github-hosted' -or
    $env:GITHUB_HEAD_REF -ne 'canary/rivals-windows-upgrade-46' -or $env:RUNNER_OS -ne 'Windows') {
  throw 'Canary requires the dedicated disposable GitHub-hosted Windows pull request runner.'
}
$parent = Join-Path $env:RUNNER_TEMP ('rc-canary-' + [Guid]::NewGuid().ToString('N'))
$install = Join-Path $parent 'installed'
$library = Join-Path $parent 'library'
$profile = Join-Path $parent 'synthetic-profile'
$clips = Join-Path $library 'clips'
$exe = Join-Path $install 'Rivals Clipper.exe'
$asar = Join-Path $install 'resources\app.asar'
$old = Join-Path $parent 'official-0.5.1.exe'
$zip = Join-Path $parent 'candidate.zip'
$new = Join-Path $parent 'artifact\RivalsClipper-Setup-0.5.1.exe'
$probe = Join-Path $parent 'probe.cjs'
if ($parent.Contains(' ')) { throw 'A space-free disposable NSIS /D path is required.' }
foreach ($dir in @($parent, $profile, $library, $clips)) { New-Item -ItemType Directory -Path $dir | Out-Null }

function Assert-Bytes([string] $file, [long] $size, [string] $sha) {
  if (!(Test-Path -LiteralPath $file -PathType Leaf) -or (Get-Item -LiteralPath $file).Length -ne $size) {
    throw "Unexpected artifact size: $([IO.Path]::GetFileName($file))"
  }
  $got = (Get-FileHash -Algorithm SHA256 -LiteralPath $file).Hash.ToLowerInvariant()
  if ($got -ne $sha) { throw 'Unexpected artifact SHA-256.' }
}
function Install-Canary([string] $setup) {
  # NSIS requires /D as the last argument and unquoted. Do not request auto-launch or elevation.
  $proc = Start-Process -FilePath $setup -ArgumentList @('/S', "/D=$install") -PassThru
  if (!$proc.WaitForExit(180000)) { $proc.Kill($true); throw 'Canary installer timed out.' }
  if ($proc.ExitCode -ne 0) { throw "Canary installer failed with exit code $($proc.ExitCode)." }
  if (!(Test-Path -LiteralPath $exe -PathType Leaf) -or !(Test-Path -LiteralPath $asar -PathType Leaf)) {
    throw 'Installer did not populate the disposable destination.'
  }
}
function Run-Probe([bool] $isCandidate) {
  $env:ELECTRON_RUN_AS_NODE = '1'
  try {
    & $exe $probe $asar $library $profile ($isCandidate.ToString().ToLowerInvariant())
    if ($LASTEXITCODE -ne 0) { throw "Installed package probe failed with exit code $LASTEXITCODE." }
  } finally { Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue }
}

$api = 'https://api.github.com/repos/Ferrsir/rivals-clipper'
$headers = @{ Accept='application/vnd.github+json'; 'X-GitHub-Api-Version'='2022-11-28' }
$asset = Invoke-RestMethod -Uri "$api/releases/assets/737195049" -Headers $headers -TimeoutSec 30
$oldUrl = 'https://github.com/Ferrsir/rivals-clipper/releases/download/v0.5.1/RivalsClipper-Setup-0.5.1.exe'
$oldSha = '70a389e0a60b9c51aa9e7e28321f46dbf64b8529e44c7c2687bcc38f541fe9c7'
if ($asset.id -ne 737195049 -or $asset.browser_download_url -ne $oldUrl -or
    $asset.name -ne 'RivalsClipper-Setup-0.5.1.exe' -or $asset.digest -ne "sha256:$oldSha" -or
    $asset.size -ne 201551122) { throw 'Published v0.5.1 artifact did not match the pinned identity.' }
Invoke-WebRequest -Uri $oldUrl -OutFile $old -TimeoutSec 180 -MaximumRedirection 5
Assert-Bytes $old 201551122 $oldSha


Install-Canary $old
$workspace = Join-Path $parent 'microprobe'
New-Item -ItemType Directory -Path $workspace | Out-Null
$env:ELECTRON_RUN_AS_NODE = '1'
try {
  $stdout = Join-Path $parent 'electron.stdout'
  $stderr = Join-Path $parent 'electron.stderr'
  $harness = Join-Path $PSScriptRoot 'test-native-shell-microprobe.cjs'
  if ($harness.Contains(' ') -or $workspace.Contains(' ') -or $asar.Contains(' ')) {
    throw 'A path needs explicit argument quoting.'
  }
  $node = Start-Process -FilePath $exe -ArgumentList @($harness,$workspace,$asar) -PassThru -WindowStyle Hidden -RedirectStandardOutput $stdout -RedirectStandardError $stderr
  if (!$node.WaitForExit(150000)) { $node.Kill($true); throw 'Published Electron diagnostic timed out.' }
  Get-Content -LiteralPath $stdout
  if ((Get-Item -LiteralPath $stderr).Length -gt 0) {
    Get-Content -LiteralPath $stderr | Select-Object -First 8
  }
  Write-Output "RC_ELECTRON_EXIT $($node.ExitCode)"
  if ($node.ExitCode -ne 0) { throw 'Published Electron process did not complete shell diagnostics.' }
} finally { Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue }

$hostNode = (Get-Command node.exe).Source
$hostWorkspace = Join-Path $parent 'host-node-microprobe'
New-Item -ItemType Directory -Path $hostWorkspace | Out-Null
& $hostNode $harness $hostWorkspace $asar
if ($LASTEXITCODE -ne 0) { throw 'Host Node control did not complete.' }
