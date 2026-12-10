# Signs a Saspay webhook payload locally. DOES NOT print the secret.
# Usage (PowerShell, secret must already be in env, never echo it):
#   $env:SASPAY_WEBHOOK_SECRET = "<set-in-your-session-only>"
#   .\scripts\sign-saspay-webhook.ps1 -BodyFile .\payload.json
param(
  [Parameter(Mandatory=$true)][string]$BodyFile,
  [string]$Timestamp = ""
)
$secret = $env:SASPAY_WEBHOOK_SECRET
if(-not $secret){ throw "SASPAY_WEBHOOK_SECRET not set in environment (set it locally, do not paste it in chat)." }
if(-not (Test-Path -LiteralPath $BodyFile)){ throw "BodyFile not found: $BodyFile" }
$body = [IO.File]::ReadAllText((Resolve-Path -LiteralPath $BodyFile), [Text.Encoding]::UTF8)
if(-not $Timestamp){ $Timestamp = [string][DateTimeOffset]::UtcNow.ToUnixTimeSeconds() }
$signed = "$Timestamp.$body"
$hmac = [System.Security.Cryptography.HMACSHA256]::new([Text.Encoding]::UTF8.GetBytes($secret))
$sig = ($hmac.ComputeHash([Text.Encoding]::UTF8.GetBytes($signed)) | ForEach-Object { $_.ToString('x2') }) -join ''
[pscustomobject]@{
  timestamp = $Timestamp
  signature = $sig
  header_signature = "X-Webhook-Signature: $sig"
  header_timestamp = "X-Webhook-Timestamp: $Timestamp"
  note = "Use with curl --data-binary @payload.json; do not re-serialize JSON."
} | Format-List
