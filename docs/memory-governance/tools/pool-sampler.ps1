param(
    [int]$Samples = 8,
    [int]$IntervalSec = 30,
    [string]$OutDir = "$env:TEMP\memdiag\samples"
)

Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;
using System.Collections.Generic;

public static class PoolTags3 {
    [DllImport("ntdll.dll")]
    static extern int NtQuerySystemInformation(int cls, byte[] buf, int len, out int ret);

    public sealed class Row {
        public string Tag; public long NonPaged; public long Paged; public int NpAllocs;
    }

    public static List<Row> Query(out string err) {
        err = null;
        int size = 4 * 1024 * 1024;
        byte[] buf = new byte[size];
        int ret;
        int st = NtQuerySystemInformation(22, buf, size, out ret);
        if (st == unchecked((int)0xC0000004)) {
            size = ret + 262144;
            buf = new byte[size];
            st = NtQuerySystemInformation(22, buf, size, out ret);
        }
        if (st != 0) { err = "STATUS=0x" + st.ToString("X8"); return null; }
        int count = BitConverter.ToInt32(buf, 0);
        int entrySize = 40, baseOff = 8;
        var list = new List<Row>(count);
        for (int i = 0; i < count; i++) {
            int o = baseOff + i * entrySize;
            if (o + entrySize > buf.Length) break;
            byte[] t = new byte[4];
            Array.Copy(buf, o, t, 0, 4);
            var r = new Row();
            r.Tag = Encoding.ASCII.GetString(new byte[] { t[0], t[1], t[2], t[3] });
            r.Paged = BitConverter.ToInt64(buf, o + 16);
            r.NpAllocs = BitConverter.ToInt32(buf, o + 24);
            r.NonPaged = BitConverter.ToInt64(buf, o + 32);
            list.Add(r);
        }
        return list;
    }
}
'@

New-Item -ItemType Directory -Force -Path $OutDir | Out-Null
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$tagCsv = Join-Path $OutDir "pooltags-growth-$stamp.csv"
$sysCsv = Join-Path $OutDir "system-counters-$stamp.csv"

$paths = @(
    '\Memory\Pool Nonpaged Bytes',
    '\Memory\Pool Paged Bytes',
    '\Memory\Available Bytes',
    '\Memory\Committed Bytes',
    '\Memory\Commit Limit',
    '\Memory\System Cache Resident Bytes',
    '\Memory\Modified Page List Bytes',
    '\Memory\Standby Cache Core Bytes',
    '\Memory\Standby Cache Normal Priority Bytes',
    '\Memory\Free & Zero Page List Bytes'
)

$err = $null
for ($i = 0; $i -lt $Samples; $i++) {
    $ts = Get-Date -Format 'o'
    $rows = [PoolTags3]::Query([ref]$err)
    if ($rows -ne $null) {
        $rows | Sort-Object NonPaged -Descending | Select-Object -First 40 |
            ForEach-Object {
                [pscustomobject]@{
                    Sample = $i; Time = $ts; Tag = $_.Tag
                    NonPagedMB = [math]::Round($_.NonPaged / 1MB, 2)
                    PagedMB = [math]::Round($_.Paged / 1MB, 2)
                    NpAllocs = $_.NpAllocs
                }
            } | Export-Csv -Path $tagCsv -NoTypeInformation -Encoding UTF8 -Append
    } else {
        "样本 $i Pool Tag 查询失败: $err"
    }

    $c = Get-Counter -Counter $paths -ErrorAction SilentlyContinue
    if ($c) {
        $h = @{ Sample = $i; Time = $ts }
        foreach ($s in $c.CounterSamples) {
            $name = ($s.Path -split '\\')[-1]
            $h[$name] = [math]::Round($s.CookedValue / 1MB, 2)
        }
        [pscustomobject]$h | Export-Csv -Path $sysCsv -NoTypeInformation -Encoding UTF8 -Append
    }

    if ($i -lt $Samples - 1) { Start-Sleep -Seconds $IntervalSec }
}

"采样完成: $Samples 个样本, 间隔 ${IntervalSec}s"
"Tag 数据: $tagCsv"
"系统计数器: $sysCsv"
