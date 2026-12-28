# Measure only the 3D engines of this test's Electron GPU process.
param([Parameter(Mandatory = $true)][int]$GpuProcessId)
$ErrorActionPreference = 'Stop'
$category = [System.Diagnostics.PerformanceCounterCategory]::new('GPU Engine')
$counters = @($category.GetInstanceNames() | Where-Object {
    $_ -like "pid_${GpuProcessId}_*_engtype_3D"
} | ForEach-Object {
    [System.Diagnostics.PerformanceCounter]::new('GPU Engine', 'Utilization Percentage', $_, $true)
})
if (!$counters.Count) { throw 'No 3D counter found for the Electron GPU process' }
try {
    foreach ($counter in $counters) { $null = $counter.NextValue() }
    $samples = @(1..5 | ForEach-Object {
        Start-Sleep -Milliseconds 1000
        $values = foreach ($counter in $counters) { $counter.NextValue() }
        [math]::Round(($values | Measure-Object -Maximum).Maximum, 2)
    })
    [pscustomobject]@{
        samplePercent = $samples
        meanPercent = [math]::Round(($samples | Measure-Object -Average).Average, 2)
    } | ConvertTo-Json -Compress
} finally {
    foreach ($counter in $counters) { $counter.Dispose() }
}
