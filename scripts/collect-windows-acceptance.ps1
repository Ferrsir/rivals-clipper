# Read-only collection. Does not install, execute the installer, or start capture.
param(
  [Parameter(Mandatory=$true)][string] $Installer,
  [Parameter(Mandatory=$true)][string] $Output
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
if ($env:OS -ne 'Windows_NT') { throw 'Run on the Windows acceptance machine.' }
$file = Get-Item -LiteralPath $Installer -ErrorAction Stop
if ($file.PSIsContainer) { throw 'Installer must be a file.' }
if (Test-Path -LiteralPath $Output) { throw 'Output already exists; choose a fresh receipt path.' }
$os = Get-CimInstance Win32_OperatingSystem
$gpu = @(Get-CimInstance Win32_VideoController | ForEach-Object {
  @{ name=$_.Name; driver=$_.DriverVersion; resolution=@($_.CurrentHorizontalResolution,$_.CurrentVerticalResolution) }
})
$signature = Get-AuthenticodeSignature -LiteralPath $file.FullName
$checks = @{}
foreach ($name in @('owner_pilot_isolation','local_onboarding','keyboard_nvda_zoom','library_201_plus',
  'studio_local_export','real_hit_accuracy','capture_boundaries','game_only_audio','mic_track_sync',
  'gpu_performance_hdr','manual_higher_version_upgrade','automatic_update_cancel_busy_relaunch',
  'signing_licenses','owner_launch_approval')) { $checks[$name] = @{status='pending'; evidence=''} }
$receipt = @{ created_utc=[DateTime]::UtcNow.ToString('o'); source_commit='FILL_EXACT_SHA';
  windows=@{version=$os.Version; build=$os.BuildNumber}; gpu=$gpu;
  installer=@{name=$file.Name; bytes=$file.Length; sha256=(Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256).Hash.ToLowerInvariant(); signature=$signature.Status.ToString()};
  checks=$checks; note='Hardware results must be filled from actual observation. Pending is not a pass. Review machine metadata before sharing.' }
$receipt | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $Output -Encoding utf8 -NoClobber
Write-Output 'Receipt created with pending acceptance fields. No installer was executed.'
