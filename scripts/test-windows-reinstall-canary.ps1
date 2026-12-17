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
function Install-Canary([string] $setup, [switch] $DefaultFolder) {
  # NSIS requires /D as the last argument and unquoted. Do not request auto-launch or elevation.
  $nativeArgs = if ($DefaultFolder) { @('/S') } else { @('/S', "/D=$install") }
  $proc = Start-Process -FilePath $setup -ArgumentList $nativeArgs -PassThru -WindowStyle Hidden
  if (!$proc.WaitForExit(180000)) { $proc.Kill($true); throw 'Canary installer timed out.' }
  if ($proc.ExitCode -ne 0) { throw "Canary installer failed with exit code $($proc.ExitCode)." }
  if (!$DefaultFolder -and (!(Test-Path -LiteralPath $exe -PathType Leaf) -or !(Test-Path -LiteralPath $asar -PathType Leaf))) {
    throw 'Installer did not populate the disposable destination.'
  }
}
function Run-Probe([bool] $isCandidate, [string] $version) {
  $env:ELECTRON_RUN_AS_NODE = '1'
  try {
    & $exe $probe $asar $library $profile ($isCandidate.ToString().ToLowerInvariant()) $version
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

if (!$env:RC_ARTIFACT_READ_TOKEN) { throw 'Read access to pinned CI artifact is required.' }
$headers.Authorization = "Bearer $env:RC_ARTIFACT_READ_TOKEN"
Remove-Item Env:RC_ARTIFACT_READ_TOKEN
$artifact = Invoke-RestMethod -Uri "$api/actions/artifacts/17134332908" -Headers $headers -TimeoutSec 30
$zipSha = 'ebf49a73d42c3f976aa8428068b3194817cb75962d1721537ba99f2d212b63d2'
if ($artifact.id -ne 17134332908 -or $artifact.name -ne 'RivalsClipper-Setup' -or $artifact.expired -or
    $artifact.digest -ne "sha256:$zipSha" -or $artifact.size_in_bytes -ne 201562206 -or
    $artifact.workflow_run.id -ne 50093242037 -or
    $artifact.workflow_run.head_sha -ne '734c4da92336c9b2e7d091c29b6113f4f229b420') { throw 'Pinned PR #46 build artifact identity mismatch.' }
# Do not preserve the read token across the storage provider's redirect.
Invoke-WebRequest -Uri "$api/actions/artifacts/17134332908/zip" -Headers $headers -OutFile $zip -TimeoutSec 180 -MaximumRedirection 5
$headers.Remove('Authorization')
Assert-Bytes $zip 201562206 $zipSha
$archive = [IO.Compression.ZipFile]::OpenRead($zip)
try {
  if ($archive.Entries.Count -ne 1 -or $archive.Entries[0].FullName -cne 'RivalsClipper-Setup-0.5.1.exe' -or
      $archive.Entries[0].Length -le 0 -or $archive.Entries[0].Length -gt 300000000) {
    throw 'Unexpected candidate ZIP manifest.'
  }
} finally { $archive.Dispose() }
Expand-Archive -LiteralPath $zip -DestinationPath (Split-Path $new)
$newSha = (Get-FileHash -LiteralPath $new -Algorithm SHA256).Hash.ToLowerInvariant()
Write-Output "Verified release installer SHA-256 $oldSha and candidate extracted installer SHA-256 $newSha"

@'
const path = require('node:path');
const fs = require('node:fs');
const assert = require('node:assert/strict');
const [asar, library, profile, candidate, version] = process.argv.slice(2);
const pkg = require(path.join(asar, 'package.json'));
assert.equal(pkg.version, version);
const pointer = fs.readFileSync(path.join(profile, 'library-root.txt'), 'utf8').trim();
assert.equal(pointer, library);
const settings = require(path.join(asar, 'dist/main/settings.js')).loadSettings(pointer);
assert.equal(settings.rootFolder, library);
assert.equal(settings.bufferSeconds, 31);
assert.equal(settings.recordMic, false);
assert.equal(settings.aiTagging, false);
assert.equal(settings.aiProvider, 'codex');
const clips = require(path.join(asar, 'dist/main/clip-store.js')).listClips(path.join(library, 'clips'));
assert.equal(clips.length, 1);
assert.equal(clips[0].id, 'synthetic-local-only');
if (candidate === 'true') {
  const consentFile = path.join(profile, 'clip-tagging-consent.json');
  assert.equal(fs.existsSync(consentFile), false);
  const { AiTagConsent } = require(path.join(asar, 'dist/main/ai-tag-consent.js'));
  assert.equal(new AiTagConsent(consentFile).allows({ provider: 'codex', rootFolder: library }), false);
  const renderer = fs.readFileSync(path.join(asar, 'renderer/renderer.js'), 'utf8');
  assert.match(renderer, /final hit/);
} else {
  assert.equal(fs.existsSync(path.join(asar, 'dist/main/ai-tag-consent.js')), false);
}
console.log('Packaged '+version+' reads the fixture settings, local clip, and expected consent behavior.');
'@ | Set-Content -LiteralPath $probe -Encoding utf8

# Probe the fixture through production modules, no gameplay, provider login, telemetry or real media.
$settingsFile = Join-Path $library 'settings.json'
$clipFile = Join-Path $clips 'synthetic-local-only.mp4'
$sidecarFile = Join-Path $clips 'synthetic-local-only.json'
$pointerFile = Join-Path $profile 'library-root.txt'
$files = @($settingsFile, $clipFile, $sidecarFile, $pointerFile)
Install-Canary $old
$ffmpeg = Join-Path $install 'resources\native\ffmpeg.exe'
& $ffmpeg -nostdin -v error -f lavfi -i 'color=c=blue:s=160x90:r=24:d=1' -f lavfi -i 'sine=f=880:d=1' -c:v libx264 -c:a aac -shortest $clipFile
if ($LASTEXITCODE -ne 0 -or !(Test-Path -LiteralPath $clipFile -PathType Leaf)) { throw 'Could not generate the synthetic video and tone.' }
@{rootFolder=$library; bufferSeconds=31; recordMic=$false; aiTagging=$false; aiProvider='codex'} |
  ConvertTo-Json | Set-Content -LiteralPath $settingsFile -Encoding utf8
@{version=1; id='synthetic-local-only'; videoFile=$clipFile; createdAt=1; durationMs=1000; events=@()} |
  ConvertTo-Json | Set-Content -LiteralPath $sidecarFile -Encoding utf8
[IO.File]::WriteAllText($pointerFile, $library)
$before = @{}
foreach ($f in $files) { $before[$f] = (Get-FileHash -Algorithm SHA256 -LiteralPath $f).Hash }

Run-Probe $false '0.5.1'
$oldAsar = (Get-FileHash -Algorithm SHA256 -LiteralPath $asar).Hash
Install-Canary $new
Run-Probe $true '0.5.1'
$newAsar = (Get-FileHash -Algorithm SHA256 -LiteralPath $asar).Hash
if ($newAsar -eq $oldAsar) { throw 'Reinstall did not replace the packaged application.' }
foreach ($f in $files) {
  if ((Get-FileHash -Algorithm SHA256 -LiteralPath $f).Hash -ne $before[$f]) { throw 'Synthetic local data was not preserved.' }
}
& $ffmpeg -nostdin -v error -i $clipFile -map 0:v:0 -map 0:a:0 -f null NUL
if ($LASTEXITCODE -ne 0) { throw 'Synthetic video or tone would not decode after reinstall.' }
Write-Output "RC_CANARY_PASS exact published v0.5.1 -> PR #46 v0.5.1 reinstall; installed app.asar changed, packaged runtime probes passed, byte-identical synthetic settings, clip, metadata and profile pointer, and no AI consent granted."
Write-Output 'This was a same-version reinstall. It did not invoke the GUI or higher-version auto-update path and is not approval to publish.'

# Restore the official old build so the actual higher-version test starts with the released updater.
$higher = $env:RC_HIGHER_INSTALLER
$higherSha = $env:RC_HIGHER_SHA
if (!$higher -or !$higherSha -or !(Test-Path -LiteralPath $higher -PathType Leaf)) {
  throw 'Canary-only higher-version installer is missing.'
}
$full = [IO.Path]::GetFullPath($higher)
$prefix = [IO.Path]::GetFullPath($env:RUNNER_TEMP).TrimEnd('\') + '\rc-higher-'
if (!$full.StartsWith($prefix,[StringComparison]::OrdinalIgnoreCase) -or
    !($full -like '*\release\RivalsClipper-Setup-0.5.2.exe') -or $higherSha -notmatch '^[a-f0-9]{64}$') {
  throw 'Higher-version installer is not a checksum-pinned hosted-runner build.'
}
Assert-Bytes $full (Get-Item -LiteralPath $full).Length $higherSha
Install-Canary $old
Run-Probe $false '0.5.1'
if ((Get-FileHash -Algorithm SHA256 -LiteralPath $asar).Hash -ne $oldAsar) { throw 'Exact published package was not restored.' }

function Check-Files {
  foreach ($f in $files) {
    if ((Get-FileHash -Algorithm SHA256 -LiteralPath $f).Hash -ne $before[$f]) { throw 'Higher-version upgrade changed synthetic local data.' }
  }
  $codec = Join-Path $install 'resources\native\ffmpeg.exe'
  & $codec -nostdin -v error -i $clipFile -map 0:v:0 -map 0:a:0 -f null NUL
  if ($LASTEXITCODE -ne 0) { throw 'Synthetic video or tone would not decode after upgrade.' }
}

# Disposable hosted profile only; never reuse real login/settings.
$profiles = @(
  (Join-Path $env:APPDATA 'Rivals Clipper'),
  (Join-Path $env:APPDATA 'rivals-clipper')
)
foreach ($appProfile in $profiles) {
  $target = Join-Path $appProfile 'library-root.txt'
  $grant = Join-Path $appProfile 'clip-tagging-consent.json'
  if ((Test-Path -LiteralPath $target) -or (Test-Path -LiteralPath $grant)) {
    throw 'Unexpected pre-existing Rivals profile on disposable runner.'
  }
  New-Item -Force -ItemType Directory -Path $appProfile | Out-Null
  [IO.File]::WriteAllText($target, $library)
}

function Test-NativeRoute([string] $label) {
  $download = Join-Path $parent ("download-" + $label)
  $receipt = Join-Path $parent ("native-" + $label + ".txt")
  $harness = Join-Path $PSScriptRoot 'test-windows-upgrade-fixture.cjs'
  $ruleName = "Rivals-ephemeral-" + [Guid]::NewGuid().ToString('N')
  $rule = New-NetFirewallRule -Name $ruleName -DisplayName $ruleName -Direction Outbound -Program $exe -RemoteAddress Internet -Action Block -Enabled True -ErrorAction Stop
  if ($rule.Action -ne 'Block') { throw 'Could not isolate disposable GUI from the real feed.' }
  try {
    $isolate = Get-NetFirewallApplicationFilter -AssociatedNetFirewallRule $rule
    if ($isolate.Program -ne $exe) { throw 'Firewall isolation scoped to wrong executable.' }
    $env:RC_NATIVE_RECEIPT = $receipt
    $env:ELECTRON_RUN_AS_NODE = '1'
    try {
      & $exe $harness $asar $library $install $download $full $higherSha | Out-Host
      if ($LASTEXITCODE -ne 0) { throw 'Installed v0.5.1 updater fixture failed.' }
    } finally {
      Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
      Remove-Item Env:RC_NATIVE_RECEIPT -ErrorAction SilentlyContinue
    }
    $until = (Get-Date).AddSeconds(195)
    $nsis = -1
    $sawRelaunch = $false
    $newInstalled = $false
    do {
      Start-Sleep -Milliseconds 650
      $nativeApp = @(Get-CimInstance Win32_Process -Filter "Name='Rivals Clipper.exe'" |
        Where-Object { $_.ExecutablePath -eq $exe -and $_.CommandLine -match '(?i)(?:^|\s)--updated(?:\s|$)' })
      if ($nativeApp.Count -gt 0) { $sawRelaunch = $true }
      try {
        $newInstalled = (Test-Path -LiteralPath $exe -PathType Leaf) -and
            ((Get-FileHash -Algorithm SHA256 -LiteralPath $asar).Hash -notin @($oldAsar,$newAsar))
      } catch { $newInstalled = $false }
      if (Test-Path -LiteralPath $receipt) {
        $lastLine = Get-Content -LiteralPath $receipt -Tail 1
        if ($lastLine -match '^NSIS_EXIT=(\d+)$') { $nsis = [int]$Matches[1] }
      }
    } until (($newInstalled -and $sawRelaunch -and $nsis -eq 0) -or ($nsis -gt 0) -or ((Get-Date) -gt $until))
    $stage = if (Test-Path -LiteralPath $receipt) { (Get-Content -LiteralPath $receipt -Tail 1) } else { 'no PowerShell receipt' }
    Write-Host "RC_NATIVE_DIAGNOSTIC mode=$label receipt=$stage changed=$newInstalled relaunched=$sawRelaunch NSISExit=$nsis"
    if ($newInstalled) {
      Run-Probe $true '0.5.2' | Out-Host
      Check-Files | Out-Host
    }
    foreach ($appProfile in $profiles) {
      if ((Get-Content -Raw -LiteralPath (Join-Path $appProfile 'library-root.txt')) -ne $library -or
          (Test-Path -LiteralPath (Join-Path $appProfile 'clip-tagging-consent.json'))) {
        throw 'Real canary profile was changed or gained a grant.'
      }
    }
    return ($newInstalled -and $sawRelaunch -and $nsis -eq 0)
  } finally {
    # Only stop canary executables with the exact verified path. No user PC is involved.
    @(Get-CimInstance Win32_Process -Filter "Name='Rivals Clipper.exe'" |
      Where-Object { $_.ExecutablePath -eq $exe }) | ForEach-Object { Stop-Process -Id $_.ProcessId -ErrorAction SilentlyContinue }
    Remove-NetFirewallRule -Name $ruleName
  }
}

$custom = Test-NativeRoute 'custom'
# Announce via stdout, then uninstall only this exact scratch copy; the default case
# requires no remembered previous NSIS destination. The external fixture is retained.
if (!(($install + '\').StartsWith($parent + '\',[StringComparison]::OrdinalIgnoreCase))) {
  throw 'Scope guard: custom package is not inside disposable scratch.'
}
$uninstaller = Join-Path $install 'Uninstall Rivals Clipper.exe'
if (!(Test-Path -LiteralPath $uninstaller -PathType Leaf)) { throw 'Expected disposable uninstaller missing.' }
$u = Start-Process -FilePath $uninstaller -ArgumentList @('/S','--updated') -WindowStyle Hidden -PassThru
if (!$u.WaitForExit(90000) -or $u.ExitCode -ne 0) { throw 'Could not reset custom install before testing the default destination.' }
for ($i=0; $i -lt 20 -and (Test-Path -LiteralPath $exe); $i++) { Start-Sleep -Milliseconds 500 }
if (Test-Path -LiteralPath $exe) { throw 'Custom Windows canary remained after uninstall.' }
Install-Canary $old -DefaultFolder
$roots = @(
 (Join-Path $env:LOCALAPPDATA 'Programs\Rivals Clipper'),
 (Join-Path $env:LOCALAPPDATA 'Programs\rivals-clipper'),
 (Join-Path $env:ProgramFiles 'Rivals Clipper')
)
$detected = @($roots | Where-Object { Test-Path -LiteralPath (Join-Path $_ 'Rivals Clipper.exe') -PathType Leaf })
if ($detected.Count -ne 1) { throw 'Default installer did not select exactly one known Rivals destination.' }
$install = $detected[0]
$exe = Join-Path $install 'Rivals Clipper.exe'
$asar = Join-Path $install 'resources\app.asar'
Run-Probe $false '0.5.1'
if ((Get-FileHash -Algorithm SHA256 -LiteralPath $asar).Hash -ne $oldAsar) { throw 'Incorrect default package.' }
$default = Test-NativeRoute 'default'
Write-Output ('RC_NATIVE_AB custom={0} default={1} scratchSHA={2}' -f $custom,$default,$higherSha)
if (!$custom -or !$default) { throw 'At least one automatic destination or GUI relaunch remains unverified.' }
