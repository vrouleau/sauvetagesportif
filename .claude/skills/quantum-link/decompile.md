# Reading QuantumSW.exe (what Quantum reads and writes)

Quantum has no public protocol doc. Its software is .NET, so its classes and method bodies can be inspected with PowerShell reflection — no extra tools (no .NET SDK / ILSpy on this machine). Everything in `docs/TIMING_CONSOLE_INTEGRATION.md` about the DH Splash protocol was found this way.

Install: `C:\SwissTiming\DRC64App\Quantum\Swimming\` — `QuantumSW.exe` (UI, Splash link, simulator) and `SwissTiming.Quantum.Core.dll` (timer, `QuantumTimer.SimulateEvent`).

## Load the assembly

```powershell
$dir='C:\SwissTiming\DRC64App\Quantum\Swimming'
[AppDomain]::CurrentDomain.add_AssemblyResolve({ param($s,$e) $n=($e.Name -split ',')[0]; $p=Join-Path $dir "$n.dll"; if (Test-Path $p) { [Reflection.Assembly]::LoadFrom($p) } })
$a=[Reflection.Assembly]::LoadFrom("$dir\QuantumSW.exe")
try { $types=$a.GetTypes() } catch [Reflection.ReflectionTypeLoadException] { $types=$_.Exception.Types | Where-Object { $_ } }
$mod=$a.ManifestModule; $f=[Reflection.BindingFlags]'Public,NonPublic,Instance,Static,DeclaredOnly'
```

## XML shape: fields + serializer attributes

The `SplashXml*` classes are what Quantum (de)serializes; an attribute not declared here is ignored.
```powershell
foreach ($tn in 'SplashXmlEvent','SplashXmlSwimmStyle','SplashXmlHeat','SplashXmlEntry','SplashXmlAthlete','SplashXmlResult','SplashXmlSplit','SplashXmlSession') {
  $t=$types | Where-Object Name -eq $tn; "== $tn"
  $t.GetFields($f) | ForEach-Object { "  $($_.FieldType.Name) $($_.Name)  " + (($_.CustomAttributes | % { $_.ToString() -replace 'System.Xml.Serialization.','' }) -join ' ') } }
```

## What a method does: strings, calls, fields in IL order

```powershell
function Show-Refs($t,$mn){ foreach ($m in ($t.GetMethods($f) | ? Name -eq $mn)) { $md=$m.Module; $b=$m.GetMethodBody().GetILAsByteArray(); $o=@()
  for ($i=0;$i -lt $b.Length;$i++) { $op=$b[$i]; try {
    if ($op -eq 0x72) { $o+='"'+$md.ResolveString([BitConverter]::ToInt32($b,$i+1))+'"'; $i+=4 }
    elseif ($op -in 0x28,0x6F,0x73) { $x=$md.ResolveMethod([BitConverter]::ToInt32($b,$i+1)); $o+="$($x.DeclaringType.Name).$($x.Name)"; $i+=4 }
    elseif ($op -in 0x7B,0x7D) { $x=$md.ResolveField([BitConverter]::ToInt32($b,$i+1)); $o+=$(if($op -eq 0x7D){'SET '}else{'get '})+"$($x.DeclaringType.Name).$($x.Name)"; $i+=4 }
  } catch {} }; "### $($t.Name).$mn"; $o -join ' | ' } }
Show-Refs ($types | ? Name -eq 'LSTSplashRead') 'CreateEventFromXmlEv'
```
For branch logic (conditions, loops), print opcodes with offsets: decode `0x2B-0x37` (short branches, target = next + sbyte) and `0x38-0x44` (long), `0x11/0x13` ldloc.s/stloc.s, `0x16-0x1E` ldc.i4.N. Enough to read `if (State == 1) return` style checks.

## Find who uses something

Scan every method's IL for a call (`0x28/0x6F`) or field store (`0x7D`) resolving to a given name — e.g. who sets `SplashXmlResult.backuptime1` → `SplashOneWriteElem.FillInfo`. Plain string search also works: `[Text.Encoding]::Unicode.GetString([IO.File]::ReadAllBytes(exe))` + regex (command names like `ASK RESULTS` are UTF-16 literals).

## Where things live (6.1.21.0)

| Topic | Type.Method |
|---|---|
| Commands Quantum accepts from `splash_send.txt` | `LSTSplashRead.AddOneElem(String[])` (also: state 1 = ignore all) |
| Start list import (`<STARTLIST>` / `<MEET>`) | `LSTSplashRead.ProcessXmlInfo`, `CreateEventFromXmlEv`, `CreateHeatFromXmlHeat` |
| ASK RESULTS → heat lookup → reply | `LSTSplashRead.AddOneElem`, `IODH_Splash.Export`, `RaceContext.GetOneHeat` |
| Result XML values and formats | `SplashOneWriteElem.FillInfo`, `FormatReactionTimeLenex` |
| Write queue (state 4 = waiting for our answer) | `IODH_Splash.WriteNextSplashWrite`, `AddOneSplashWrite`, `RestoreAndResendLast` |
| Simulator script parsing / pulses | `SimulatorSW.ReadSimulatorFile`, `DecodeCommands`, `GetNextEvent`, `ExecuteTask`; `QuantumTimer.SimulateEvent` (Core dll) |
| Simu tab options (ForceArm=on, ForceEnable=off, UseTimer=on, hardcoded) | `SimuConfigViewModel.ExtendedConstructor`, `PlaySimuFile` |
| Simu tab shown | `RaceViewModel.OnMeetCmd` (needs `TimingParams.Enable_Simulator`) |

Names may change in other Quantum versions; re-check with the field/refs dumps above.
