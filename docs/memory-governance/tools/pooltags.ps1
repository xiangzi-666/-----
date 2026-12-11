param(
    [int]$Top = 25,
    [string]$SnapshotDir = ""
)

Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;
using System.Collections.Generic;

public static class PoolTags2 {
    [DllImport("ntdll.dll")]
    static extern int NtQuerySystemInformation(int cls, byte[] buf, int len, out int ret);

    public sealed class Row {
        public string Tag; public long NonPaged; public long Paged;
        public int NpAllocs; public int NpFrees;
    }

    public static List<Row> Query(out string err) {
        err = null;
        int size = 2 * 1024 * 1024;
        byte[] buf = new byte[size];
        int ret;
        int st = NtQuerySystemInformation(22, buf, size, out ret);
        if (st == unchecked((int)0xC0000004)) {
            size = ret + 65536;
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
            r.NpFrees = BitConverter.ToInt32(buf, o + 28);
            r.NonPaged = BitConverter.ToInt64(buf, o + 32);
            list.Add(r);
        }
        return list;
    }
}
'@

$err = $null
$rows = [PoolTags2]::Query([ref]$err)

if ($null -eq $rows) {
    "Pool Tag 查询失败: $err"
    exit 1
}

"Pool Tag 条目总数: $($rows.Count)"
"非分页合计: {0:N1} MB / 分页合计: {1:N1} MB" -f (($rows | Measure-Object NonPaged -Sum).Sum / 1MB), (($rows | Measure-Object Paged -Sum).Sum / 1MB)
""

$rows | Sort-Object NonPaged -Descending | Select-Object -First $Top |
    Format-Table @{n='Tag';e={$_.Tag}},
                 @{n='非分页MB';e={[math]::Round($_.NonPaged/1MB,2)}},
                 @{n='分页MB';e={[math]::Round($_.Paged/1MB,2)}},
                 @{n='分配次数';e={$_.NpAllocs}},
                 @{n='未释放差';e={$_.NpAllocs - $_.NpFrees}} -AutoSize

if ($SnapshotDir -and (Test-Path $SnapshotDir)) {
    $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
    $path = Join-Path $SnapshotDir "pooltags-$stamp.csv"
    $rows | Sort-Object NonPaged -Descending | Select-Object Tag, NonPaged, Paged, NpAllocs, NpFrees |
        Export-Csv -Path $path -NoTypeInformation -Encoding UTF8
    "快照已保存: $path"
}
