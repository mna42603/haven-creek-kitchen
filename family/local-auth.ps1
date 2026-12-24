# Windows PowerShell 5.1. Report-only check for local-auth.json.
# The path is data, never interpolated into script text. This script never changes the file.
# Prints one JSON line with flags and counts only: never account names, SIDs or paths.
$ErrorActionPreference = 'Stop'
$file = [IO.FileInfo]::new($env:KITCHEN_AUTH_FILE)
if (-not $file.Exists) { throw 'Missing' }
$me = [Security.Principal.WindowsIdentity]::GetCurrent().User
$system = [Security.Principal.SecurityIdentifier]::new('S-1-5-18')
$admins = [Security.Principal.SecurityIdentifier]::new('S-1-5-32-544')
$link = [bool]($file.Attributes -band [IO.FileAttributes]::ReparsePoint)
$acl = $file.GetAccessControl()
$owner = $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value
$everyone = 0; $capability = 0; $builtin = 0; $account = 0; $other = 0
foreach ($rule in $acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])) {
  if ($rule.AccessControlType -ne 'Allow') { continue }
  $v = $rule.IdentityReference.Value
  if ($v -eq $me.Value -or $v -eq $system.Value -or $v -eq $admins.Value) { continue }
  if ($v -eq 'S-1-1-0' -or $v -eq 'S-1-5-11') { $everyone++ }
  elseif ($v.StartsWith('S-1-15-')) { $capability++ }
  elseif ($v.StartsWith('S-1-5-32-')) { $builtin++ }
  elseif ($v.StartsWith('S-1-5-21-')) { $account++ }
  else { $other++ }
}
[pscustomobject]@{
  link = $link
  ownerOk = ($owner -eq $me.Value -or $owner -eq $admins.Value)
  everyone = $everyone
  capability = $capability
  builtin = $builtin
  account = $account
  other = $other
} | ConvertTo-Json -Compress
