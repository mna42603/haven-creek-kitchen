# Windows PowerShell 5.1. The path is data, never interpolated into script text.
$ErrorActionPreference = 'Stop'
$root = [IO.DirectoryInfo]::new($env:KITCHEN_CAPTURE_ROOT)
$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User
$inherit = [Security.AccessControl.InheritanceFlags]'ContainerInherit, ObjectInherit'
$full = [Security.AccessControl.FileSystemRights]::FullControl
$broad = @('S-1-1-0', 'S-1-5-11', 'S-1-5-32-545')
function Assert-PrivateItem([IO.FileSystemInfo]$Item) {
  $Item.Refresh()
  if (-not $Item.Exists) { throw 'Missing' }
  if ($Item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Link' }
  $acl = $Item.GetAccessControl()
  if ($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -ne $sid.Value) { throw 'Owner' }
  $hasOwner = $false
  foreach ($rule in $acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])) {
    if ($rule.AccessControlType -eq 'Deny') { throw 'Denied' }
    if ($rule.AccessControlType -ne 'Allow') { continue }
    $id = $rule.IdentityReference.Value
    if ($broad -contains $id) { throw 'Shared' }
    if ($id -ne $sid.Value) { throw 'Shared' }
    if (($rule.FileSystemRights -band $full) -ne $full -or $rule.PropagationFlags -ne 'None') { continue }
    if ($Item -is [IO.DirectoryInfo] -and ($rule.InheritanceFlags -band $inherit) -ne $inherit) { continue }
    $hasOwner = $true
  }
  if (-not $hasOwner) { throw 'Missing owner access' }
}
for ($parent = $root.Parent; $null -ne $parent; $parent = $parent.Parent) {
  if (-not $parent.Exists -or ($parent.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'Unsafe parent' }
}
if (-not $root.Exists) {
  $acl = [Security.AccessControl.DirectorySecurity]::new()
  $acl.SetOwner($sid)
  $acl.SetAccessRuleProtection($true, $false)
  $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid, $full, $inherit, 'None', 'Allow'))
  $root = [IO.Directory]::CreateDirectory($root.FullName, $acl)
}
Assert-PrivateItem $root
if ($env:KITCHEN_NEW_CAPTURE) {
  $file = [IO.FileInfo]::new($env:KITCHEN_NEW_CAPTURE)
  if ($file.DirectoryName -ne $root.FullName -or $file.Length -ne 0 -or ($file.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'Unexpected file' }
  $acl = $file.GetAccessControl()
  if ($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -ne $sid.Value) {
    $acl.SetOwner($sid)
    $file.SetAccessControl($acl)
  }
  Assert-PrivateItem $file
} elseif ($env:KITCHEN_CHECK_CAPTURE) {
  $file = [IO.FileInfo]::new($env:KITCHEN_CHECK_CAPTURE)
  if ($file.DirectoryName -ne $root.FullName) { throw 'Unexpected file' }
  Assert-PrivateItem $file
} else {
  foreach ($item in $root.EnumerateFileSystemInfos()) { Assert-PrivateItem $item }
}
