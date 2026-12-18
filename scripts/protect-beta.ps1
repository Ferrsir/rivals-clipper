# Public repository. Only the ciphertext and its checksum may enter the upload directory.
param([switch] $Prepare)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true

$recipient = $env:BETA_RECIPIENT
if (!$recipient -or $recipient -cnotmatch '\Aage1(?:[023456789acdefghjklmnpqrstuvwxyz]{58}|pq1[023456789acdefghjklmnpqrstuvwxyz]{1952})\z') {
  throw 'Expected one native age public recipient.'
}
$tool = Join-Path $env:RUNNER_TEMP 'sixstack-age-v1.4.0'
$age = Join-Path $tool 'age/age.exe'
if ($Prepare) {
  New-Item -ItemType Directory -Path $tool | Out-Null
  $archive = Join-Path $tool 'age-v1.4.0-windows-amd64.zip'
  Invoke-WebRequest -TimeoutSec 60 -Uri 'https://github.com/FiloSottile/age/releases/download/v1.4.0/age-v1.4.0-windows-amd64.zip' -OutFile $archive
  if ((Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash -ne '127128b0b996b289f83515cf623665c720260cbfbb3546fbf5954e5f50b7b45f') {
    throw 'Unexpected age archive digest.'
  }
  Expand-Archive -LiteralPath $archive -DestinationPath $tool
}
# Check the extracted binary again after the build, immediately before use.
if ((Get-FileHash -LiteralPath $age -Algorithm SHA256).Hash -ne '9524968f96e3295ff5366c722aa60270e6833f3e4f6886660558fba34fc377a7' -or
    (& $age --version).Trim() -cne 'v1.4.0') { throw 'Unexpected age executable.' }
if ($Prepare) {
  # age validates the native recipient checksum and key encoding before packaging.
  & $age --encrypt --recipient $recipient --output (Join-Path $tool 'probe.age') (Join-Path $tool 'age/LICENSE')
  exit $LASTEXITCODE
}

$version = "0.5.2-beta.$env:GITHUB_RUN_NUMBER"
$name = "RivalsClipperBeta-Setup-$version.exe"
$proof = Get-Content -Raw -LiteralPath release/beta-receipt.json | ConvertFrom-Json
if ($proof.result -cne 'pass' -or $proof.source -cne $env:GITHUB_SHA -or $proof.installer -cne $name -or
    $proof.version -cne $version -or (Get-Content -Raw -LiteralPath release/SHA256SUMS.txt).TrimEnd() -cne "$($proof.sha256)  $name") {
  throw 'Expected a matching Windows acceptance receipt and installer checksum.'
}
$files = @(
  "release/$name", 'release/SHA256SUMS.txt', 'release/beta-receipt.json',
  'docs/beta/owner-checklist.md', 'docs/beta/tester-guide.md',
  'docs/release/third-party/ffmpeg-minimal-version.txt',
  'docs/release/third-party/ffmpeg-minimal-buildconf.txt',
  'docs/release/third-party/ffmpeg-minimal-build-info.json',
  'native/bin/ffmpeg-sources.json', 'native/bin/ffmpeg-runtime-sources.json', 'native/bin/ffmpeg-toolchain.txt'
)
$zip = Join-Path $env:RUNNER_TEMP 'SixStack-Beta.zip'
$bundle = [IO.Compression.ZipFile]::Open($zip, 'Create')
try {
  foreach ($file in $files) {
    $item = Get-Item -LiteralPath $file
    if (!$item.Length -or $item.Attributes.HasFlag([IO.FileAttributes]::ReparsePoint)) { throw "Invalid beta file $file" }
    [IO.Compression.ZipFileExtensions]::CreateEntryFromFile($bundle, $item.FullName, $file, 'NoCompression') | Out-Null
  }
} finally { $bundle.Dispose() }

# Bind the actual ZIP member to the installer that opened and closed twice.
$bundle = [IO.Compression.ZipFile]::OpenRead($zip)
try {
  $stream = $bundle.GetEntry("release/$name").Open()
  try {
    if ((Get-FileHash -InputStream $stream -Algorithm SHA256).Hash -ne $proof.sha256) { throw 'Verified installer changed.' }
  } finally { $stream.Dispose() }
} finally { $bundle.Dispose() }

$out = Join-Path $env:RUNNER_TEMP 'sixstack-encrypted-only'
New-Item -ItemType Directory -Path $out | Out-Null
$encrypted = Join-Path $out 'SixStack-Beta.zip.age'
& $age --encrypt --recipient $recipient --output $encrypted $zip
if ($LASTEXITCODE -ne 0) { throw 'Encryption failed.' }
$expected = "age-encryption.org/v1`n"
$stream = [IO.File]::OpenRead($encrypted)
try {
  $header = [byte[]]::new($expected.Length)
  $stream.ReadExactly($header, 0, $header.Length)
  if ([Text.Encoding]::ASCII.GetString($header) -cne $expected -or $stream.Length -le (Get-Item -LiteralPath $zip).Length) {
    throw 'Refusing to upload an invalid age payload.'
  }
} finally { $stream.Dispose() }
$sha = (Get-FileHash -LiteralPath $encrypted -Algorithm SHA256).Hash.ToLowerInvariant()
"$sha  SixStack-Beta.zip.age" | Set-Content -LiteralPath (Join-Path $out 'SHA256SUMS.txt') -Encoding ascii
if (@(Get-ChildItem -LiteralPath $out -Force).Count -ne 2) { throw 'Unexpected upload staging content.' }
