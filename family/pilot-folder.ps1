# Windows PowerShell 5.1. The path is data, never interpolated into script text (#102).
# Creates a missing pilot data folder with owner-only permissions: inheritance off, full control
# for the current user, SYSTEM and Administrators only. Never changes an existing folder.
# Prints one JSON line with flags and counts only: never account names, SIDs or paths.
$ErrorActionPreference = 'Stop'
$dir = [IO.DirectoryInfo]::new($env:KITCHEN_PILOT_FOLDER)
$me = [Security.Principal.WindowsIdentity]::GetCurrent().User
$system = [Security.Principal.SecurityIdentifier]::new('S-1-5-18')
$admins = [Security.Principal.SecurityIdentifier]::new('S-1-5-32-544')
$inherit = [Security.AccessControl.InheritanceFlags]'ContainerInherit, ObjectInherit'
$full = [Security.AccessControl.FileSystemRights]::FullControl
$created = $false
if (-not $dir.Exists) {
  $acl = [Security.AccessControl.DirectorySecurity]::new()
  $acl.SetOwner($me)
  $acl.SetAccessRuleProtection($true, $false)
  foreach ($sid in @($me, $system, $admins)) {
    $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid, $full, $inherit, 'None', 'Allow'))
  }
  $dir = [IO.Directory]::CreateDirectory($dir.FullName, $acl)
  $created = $true
}
$dir.Refresh()
$link = [bool]($dir.Attributes -band [IO.FileAttributes]::ReparsePoint)
$acl = $dir.GetAccessControl()
$owner = $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value
$everyone = 0; $capability = 0; $builtin = 0; $account = 0; $other = 0
foreach ($rule in $acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])) {
  if ($rule.AccessControlType -ne 'Allow') { continue }
  $v = $rule.IdentityReference.Value
  # CREATOR OWNER (S-1-3-0) only stands for the owner of new items.
  if ($v -eq $me.Value -or $v -eq $system.Value -or $v -eq $admins.Value -or $v -eq 'S-1-3-0') { continue }
  if ($v -eq 'S-1-1-0' -or $v -eq 'S-1-5-11') { $everyone++ }
  elseif ($v.StartsWith('S-1-15-')) { $capability++ }
  elseif ($v.StartsWith('S-1-5-32-')) { $builtin++ }
  elseif ($v.StartsWith('S-1-5-21-')) { $account++ }
  else { $other++ }
}
[pscustomobject]@{
  created = $created
  protected = [bool]$acl.AreAccessRulesProtected
  ownerOk = ($owner -eq $me.Value -or $owner -eq $admins.Value)
  link = $link
  everyone = $everyone
  capability = $capability
  builtin = $builtin
  account = $account
  other = $other
} | ConvertTo-Json -Compress
