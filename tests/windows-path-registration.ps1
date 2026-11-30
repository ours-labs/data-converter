$ErrorActionPreference='Stop'
class FakeUserEnvironment {
  [bool] $Present
  [string] $Raw
  [Microsoft.Win32.RegistryValueKind] $Kind
  FakeUserEnvironment([bool]$present,[string]$raw,[Microsoft.Win32.RegistryValueKind]$kind) {
    $this.Present=$present
    $this.Raw=$raw
    $this.Kind=$kind
  }
  [string[]] GetValueNames(){
    if($this.Present){return @('Path')}
    return @()
  }
  [Microsoft.Win32.RegistryValueKind] GetValueKind([string]$name){return $this.Kind}
  [string] GetValue([string]$name,[string]$default,[Microsoft.Win32.RegistryValueOptions]$mode){
    if($mode -ne 'DoNotExpandEnvironmentNames'){throw 'PATH read would expand raw input'}
    return $this.Raw
  }
  [void] SetValue([string]$name,[string]$value,[Microsoft.Win32.RegistryValueKind]$kind){
    if($name -cne 'Path'){throw 'Unexpected registry write'}
    $this.Present=$true
    $this.Raw=$value
    $this.Kind=$kind
  }
  [void] DeleteValue([string]$name){
    if($name -cne 'Path'){throw 'Unexpected registry removal'}
    $this.Present=$false
    $this.Raw=''
  }
  [void] Dispose(){}
}

$implementation=@'
@ODC_PATH_SCRIPT@
'@
# This replaces the single production RegistryKey lookup with a value fixture.
# It also rejects any candidate script that could create or open a real registry key.
$lookup="[Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment',"+'$true'+')'
$create="[Microsoft.Win32.Registry]::CurrentUser.CreateSubKey('Environment')"
if(!$implementation.Contains($lookup) -or !$implementation.Contains($create)){throw 'Registry mock binding'}
$implementation=$implementation.Replace($lookup,'$testKey').Replace($create,'(throw ''Mock should have a key'')')
if($implementation -match '::CurrentUser'){throw 'Unexpected real registry lookup in the test'}
$command=[scriptblock]::Create($implementation)
$directory=$env:ODC_INSTALL_DIR
$marker=Join-Path $directory '.path-added'
$expand=[Microsoft.Win32.RegistryValueKind]::ExpandString
$string=[Microsoft.Win32.RegistryValueKind]::String
function Invoke-Path($operation,$testKey){
 $env:ODC_PATH_ACTION=$operation
 & $command
}
function Check([bool]$value,[string]$message) {
 if(!$value){throw $message}
}

$raw='%USERPROFILE%\bin;;C:\Other;'
$key=[FakeUserEnvironment]::new($true,$raw,$expand)
Invoke-Path add $key
Check ($key.Kind -eq $expand -and $key.Raw -ceq ($raw+';'+$directory)) 'Raw PATH or registry type changed on add'
Invoke-Path add $key
Check ($key.Raw -ceq ($raw+';'+$directory)) 'Duplicate install entry'
Invoke-Path remove $key
Check ($key.Present -and $key.Kind -eq $expand -and $key.Raw -ceq $raw) 'Original PATH did not round trip'

$key=[FakeUserEnvironment]::new($false,'',$expand)
Invoke-Path add $key
Check ($key.Present -and $key.Raw -ceq $directory) 'Missing PATH not added'
Invoke-Path remove $key
Check (!$key.Present) 'Absent PATH was recreated on removal'

$key=[FakeUserEnvironment]::new($true,'',$string)
Invoke-Path add $key
Invoke-Path remove $key
Check ($key.Present -and $key.Kind -eq $string -and $key.Raw -ceq '') 'Empty PATH was removed or retyped'

$env:ODC_TEST_INSTALL_DIR=$directory
$key=[FakeUserEnvironment]::new($true,'%ODC_TEST_INSTALL_DIR%;%USERPROFILE%\bin',$expand)
Invoke-Path add $key
Invoke-Path remove $key
Check ($key.Raw -ceq '%ODC_TEST_INSTALL_DIR%;%USERPROFILE%\bin') 'Pre-existing entry was rewritten'
Check (!(Test-Path -LiteralPath $marker)) 'Pre-existing PATH was erroneously marked as owned'

$key=[FakeUserEnvironment]::new($true,$raw,$expand)
Invoke-Path add $key
$key.Raw='C:\Added;'+$key.Raw+';C:\Extra'
Invoke-Path remove $key
Check ($key.Raw -ceq ('C:\Added;'+$raw+';C:\Extra')) 'Other PATH changes were lost'

[IO.File]::WriteAllText($marker,'owned')
$key=[FakeUserEnvironment]::new($true,('C:\Older;;'+$directory+';'),$string)
Invoke-Path remove $key
Check ($key.Raw -ceq 'C:\Older;;' -and $key.Kind -eq $string) 'Legacy marker did not remove only its entry'

$key=[FakeUserEnvironment]::new($true,$raw,$expand)
Invoke-Path add $key
$key.Raw+=';'+$directory
$snapshot=$key.Raw
$caught=$false
try{Invoke-Path remove $key}catch{$caught=$_.Exception.Message -eq 'User PATH contains multiple matching entries'}
Check ($caught -and $key.Raw -ceq $snapshot -and (Test-Path -LiteralPath $marker)) 'Ambiguous duplicate rewrote PATH'
