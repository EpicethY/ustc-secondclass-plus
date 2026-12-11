# Sign dist\secondclass-plus.exe with Authenticode.
#
# Execution policy blocks .ps1 by default, so run it like this:
#   powershell -ExecutionPolicy Bypass -File scripts\sign-exe.ps1
#   powershell -ExecutionPolicy Bypass -File scripts\sign-exe.ps1 -Trust
#
# Certificate sources, picked in this order:
#   1. SIGN_PFX + SIGN_PFX_PASSWORD  - a purchased certificate (.pfx)
#   2. SIGN_SHA1                     - a code-signing cert already in CurrentUser\My
#   3. neither                       - generate a self-signed cert (self-use only)
#
# Optional environment variables:
#   SIGN_TIMESTAMP_URL  timestamp server, default http://timestamp.digicert.com
#   SIGN_CERT_NAME      friendly name for the self-signed cert
#
# Notes:
#   -Trust     import the cert into the current user's Root + TrustedPublisher stores
#              (self-signed certs only; needed for the signature to show as Valid)
#   -Untrust <thumbprint>   remove a previously imported cert

param(
  [string]$Path = "dist\secondclass-plus.exe",
  [switch]$SelfSigned,
  [switch]$Force,
  # Import the signing cert into the current user's trusted stores (self-signed certs only).
  [switch]$Trust,
  # Remove a previously trusted self-signed cert by thumbprint.
  [string]$Untrust = ""
)

$ErrorActionPreference = "Stop"

if ($Untrust) {
  foreach ($store in @("Root", "TrustedPublisher")) {
    $found = Get-ChildItem "Cert:\CurrentUser\$store" -ErrorAction SilentlyContinue |
      Where-Object { $_.Thumbprint -eq $Untrust }
    foreach ($c in $found) {
      Remove-Item $c.PSPath -Force
      Write-Host "Removed from CurrentUser\$store : $($c.Subject)"
    }
  }
  exit 0
}

if (-not (Test-Path $Path)) {
  Write-Error "File not found: $Path (run npm run build:exe first)"
}

$file = (Resolve-Path $Path).Path
if ($env:SIGN_TIMESTAMP_URL) { $timestamp = $env:SIGN_TIMESTAMP_URL } else { $timestamp = "http://timestamp.digicert.com" }
$cert = $null
$source = ""

if ($env:SIGN_PFX -and -not $SelfSigned) {
  if (-not (Test-Path $env:SIGN_PFX)) { Write-Error "SIGN_PFX does not exist: $($env:SIGN_PFX)" }
  $pfxPath = (Resolve-Path $env:SIGN_PFX).Path
  $plain = $env:SIGN_PFX_PASSWORD
  if ($null -eq $plain) { $plain = "" }
  $pwd = ConvertTo-SecureString -String $plain -Force -AsPlainText
  $cert = New-Object System.Security.Cryptography.X509Certificates.X509Certificate2($pfxPath, $pwd)
  $source = "PFX: $pfxPath"
}
elseif ($env:SIGN_SHA1 -and -not $SelfSigned) {
  $cert = Get-ChildItem Cert:\CurrentUser\My -CodeSigningCert |
    Where-Object { $_.Thumbprint -eq $env:SIGN_SHA1 } | Select-Object -First 1
  if (-not $cert) { Write-Error "No code-signing cert with thumbprint $($env:SIGN_SHA1)" }
  $source = "Store: $($cert.Subject)"
}
else {
  # Note: the name goes into an X.500 subject, so avoid '+' and other delimiters.
  if ($env:SIGN_CERT_NAME) { $name = $env:SIGN_CERT_NAME } else { $name = "SecondClass Plus Self-Signed" }
  $existing = Get-ChildItem Cert:\CurrentUser\My -CodeSigningCert |
    Where-Object { $_.FriendlyName -eq $name -and $_.NotAfter -gt (Get-Date) } | Select-Object -First 1
  if ($existing -and -not $Force) {
    $cert = $existing
    Write-Host "Reusing existing self-signed cert (use -Force to regenerate)"
  }
  else {
    $cert = New-SelfSignedCertificate -Type Custom -Subject "CN=$name" `
      -KeyUsage DigitalSignature -FriendlyName $name `
      -TextExtension @("2.5.29.37={text}1.3.6.1.5.5.7.3.3", "2.5.29.19={text}") `
      -KeyAlgorithm RSA -KeyLength 2048 -HashAlgorithm SHA256 `
      -NotAfter (Get-Date).AddYears(3)
    Write-Host "Created self-signed cert: $($cert.Thumbprint)"
  }
  $source = "Self-signed: $($cert.Subject)"
}

Write-Host "Source: $source"
Write-Host "Timestamp: $timestamp"

# A self-signed cert is only trusted on machines that import it. -Trust does that for
# the current user, so the signature shows as Valid here.
if ($Trust) {
  foreach ($store in @("Root", "TrustedPublisher")) {
    $already = Get-ChildItem "Cert:\CurrentUser\$store" -ErrorAction SilentlyContinue |
      Where-Object { $_.Thumbprint -eq $cert.Thumbprint }
    if (-not $already) {
      $storeObj = New-Object System.Security.Cryptography.X509Certificates.X509Store($store, "CurrentUser")
      $storeObj.Open("ReadWrite")
      $storeObj.Add($cert)
      $storeObj.Close()
      Write-Host "Imported into CurrentUser\$store"
    }
    else {
      Write-Host "Already in CurrentUser\$store"
    }
  }
}

$before = Get-AuthenticodeSignature -FilePath $file
if ($before.Status -eq 'Valid' -and -not $Force) {
  Write-Host "Already signed (use -Force to overwrite): $($before.SignerCertificate.Subject)"
  exit 0
}

$result = Set-AuthenticodeSignature -FilePath $file -Certificate $cert `
  -HashAlgorithm SHA256 -TimestampServer $timestamp

Write-Host ""
Write-Host "Status : $($result.Status)"
Write-Host "Signer : $($result.SignerCertificate.Subject)"
Write-Host "Message: $($result.StatusMessage)"
if ($result.Status -ne 'Valid') {
  Write-Warning "Signature not trusted yet. Re-run with -Trust to import the cert for the current user."
}
Write-Host ""
Write-Host "SHA256 : $((Get-FileHash $file -Algorithm SHA256).Hash)"
