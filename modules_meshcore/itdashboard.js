/**
 * IT Dashboard - module chạy trên AGENT của MeshCentral (Windows và Linux).
 *
 * Server gửi lệnh {action:'plugin', plugin:'itdashboard', pluginaction:'collect'} theo chu kỳ.
 * Module đọc CPU, RAM, ổ đĩa, uptime, GPU rồi gửi kết quả về server bằng pluginaction 'metrics'.
 *
 * Chỉ ĐỌC số liệu tổng quát: không đọc tiến trình, tệp hay dữ liệu người dùng.
 * Viết bằng ES5 vì agent chạy trình thông dịch JavaScript nhúng (Duktape).
 */
var PLUGIN = 'itdashboard';
var running = false;

function getMesh(parent) {
    try { if (parent && typeof parent.SendCommand === 'function') return parent; } catch (e) { }
    try { return require('MeshAgent'); } catch (e) { }
    return null;
}

// Chạy một tiến trình, ghi các dòng lệnh vào stdin, trả toàn bộ stdout qua callback (null nếu lỗi / quá hạn)
function exec(file, args, lines, timeoutMs, cb) {
    var out = '', finished = false, child = null, timer = null;
    function done(ok) {
        if (finished) return; finished = true;
        try { if (timer) clearTimeout(timer); } catch (e) { }
        cb(ok ? out : null);
    }
    try {
        child = require('child_process').execFile(file, args);
        child.stdout.on('data', function (c) { if (out.length < 65536) out += c.toString(); });
        if (child.stderr) child.stderr.on('data', function () { });
        child.on('exit', function () { done(true); });
        timer = setTimeout(function () { try { child.kill(); } catch (e) { } done(false); }, timeoutMs);
        for (var i = 0; i < lines.length; i++) child.stdin.write(lines[i] + '\n');
        child.stdin.write('exit\n');
    } catch (e) { done(false); }
}

function fmtGb(bytes) { return (Math.round(bytes / 1073741824 * 10) / 10) + ' GB'; }

function cleanGpuList(arr) {
    var out = [], seen = {}, i, name;
    if (!Array.isArray(arr)) return out;
    for (i = 0; i < arr.length && out.length < 4; i++) {
        name = String(arr[i] == null ? '' : arr[i]).replace(/,?\s+(Corporation|Corp\.?|Inc\.?)(?=\s|$)/gi, '').replace(/\s+/g, ' ').trim().slice(0, 80); // bỏ hậu tố hãng cho gọn
        if (!name || seen[name]) continue;
        seen[name] = 1;
        out.push(name);
    }
    return out;
}

// ---------- Linux ----------
var LINUX_LINES = [
    "echo K $(grep -m1 -E '^(model name|Hardware|Model)' /proc/cpuinfo | cut -d: -f2)",   // tên CPU
    'echo T $(nproc 2>/dev/null)',                                                         // số luồng
    'echo C1 $(head -n1 /proc/stat)',
    'sleep 1',
    'echo C2 $(head -n1 /proc/stat)',
    "echo M $(grep -E '^(MemTotal|MemAvailable):' /proc/meminfo | tr -s ' ' | tr '\\n' ' ')",
    "echo U $(cut -d' ' -f1 /proc/uptime)",
    'if [ -f /var/run/reboot-required ]; then echo R 1; else echo R 0; fi',
    "df -P -B1 2>/dev/null | grep '^/dev/' | grep -v '^/dev/loop' | sed 's/^/D /'",
    "if command -v lspci >/dev/null 2>&1; then lspci -mm 2>/dev/null | awk -F'\"' '/\"(VGA|3D|Display)[^\"]*\"/{print \"G \" $4 \" \" $6}'; else for u in /sys/class/drm/card[0-9]/device/uevent; do [ -r \"$u\" ] && grep -E '^(PCI_ID|DRIVER)=' \"$u\" | tr '\\n' ' ' | sed 's/^/G /;s/$/\\n/'; done; fi",
    "if command -v nvidia-smi >/dev/null 2>&1; then nvidia-smi --query-gpu=name,memory.total --format=csv,noheader,nounits 2>/dev/null | sed 's/^/N /'; fi",
    'for f in /sys/class/drm/card[0-9]/device/mem_info_vram_total; do [ -r "$f" ] && echo "V $(cat "$f")"; done; true'
];

function cpuTimes(line) {
    var p = line.trim().split(/\s+/), n = [], i;
    for (i = 2; i < p.length && n.length < 8; i++) n.push(Number(p[i]) || 0);
    var total = 0; for (i = 0; i < n.length; i++) total += n[i];
    return { total: total, idle: (n[3] || 0) + (n[4] || 0) }; // idle + iowait
}

function parseLinux(text) {
    var res = { c: -1, mt: 0, mf: 0, u: 0, d: [], g: [], cn: '', cc: 0, ct: 0 }, c1 = null, c2 = null, seen = {}, gpuRaw = [], nv = [], vr = [];
    var lines = String(text).split('\n'), i, l, m;
    for (i = 0; i < lines.length; i++) {
        l = lines[i].replace(/\r/g, '').trim();
        if (l.indexOf('C1 cpu') === 0) c1 = cpuTimes(l);
        else if (l.indexOf('C2 cpu') === 0) c2 = cpuTimes(l);
        else if (l.indexOf('M ') === 0) {
            m = /MemTotal:\s*(\d+)/.exec(l); if (m) res.mt = Number(m[1]) * 1024;
            m = /MemAvailable:\s*(\d+)/.exec(l); if (m) res.mf = Number(m[1]) * 1024;
        } else if (l.indexOf('K ') === 0) {
            res.cn = l.substring(2).replace(/\s+/g, ' ').trim().slice(0, 80);
        } else if (l.indexOf('T ') === 0) {
            res.ct = Number(l.substring(2)) || 0;
        } else if (l.indexOf('U ') === 0) {
            res.u = Math.floor(parseFloat(l.substring(2)) || 0);
        } else if (l.indexOf('R ') === 0) {
            res.s = { rb: l.substring(2).trim() === '1' };   // Debian/Ubuntu/Mint: có tệp reboot-required
        } else if (l.indexOf('D ') === 0) {
            var f = l.split(/\s+/);               // D <dev> <blocks> <used> <avail> <cap%> <mount...>
            if (f.length < 7) continue;
            var mount = f.slice(6).join(' ');
            if (/^\/(boot|snap|run|var\/snap|var\/lib\/docker)/.test(mount) || seen[f[1]]) continue;
            seen[f[1]] = 1;
            res.d.push({ n: mount, t: Number(f[2]) || 0, f: Number(f[4]) || 0 });
        } else if (l.indexOf('G ') === 0) {
            gpuRaw.push(l.substring(2).trim());
        } else if (l.indexOf('N ') === 0) {            // nvidia-smi: "<tên>, <MiB>"
            m = /^N\s+(.*),\s*(\d+)\s*$/.exec(l);
            if (m) nv.push(m[1].trim() + ' (' + fmtGb(Number(m[2]) * 1048576) + ')');
        } else if (l.indexOf('V ') === 0) {            // sysfs AMD: tổng VRAM (byte)
            f = Number(l.substring(2));
            if (f > 0) vr.push(f);
        }
    }
    if (c1 && c2 && c2.total > c1.total) res.c = Math.round(100 * (1 - (c2.idle - c1.idle) / (c2.total - c1.total)));
    res.d.sort(function (a, b) { return b.t - a.t; });
    res.d = res.d.slice(0, 6);
    // NVIDIA: nvidia-smi cho tên và VRAM chính xác hơn lspci. AMD: ghép VRAM khi chỉ có một card AMD và một giá trị VRAM
    if (nv.length) gpuRaw = gpuRaw.filter(function (n) { return !/nvidia/i.test(n); }).concat(nv);
    if (vr.length === 1) {
        var amd = [], k;
        for (k = 0; k < gpuRaw.length; k++) if (/\bAMD\b|\bATI\b|Advanced Micro/.test(gpuRaw[k])) amd.push(k); // phân biệt hoa thường: "Corporation" chứa "ati"
        if (amd.length === 1) gpuRaw[amd[0]] += ' (' + fmtGb(vr[0]) + ')';
    }
    res.g = cleanGpuList(gpuRaw);
    return res;
}

// ---------- Windows (PowerShell, đọc từ stdin, một dòng duy nhất) ----------
var WIN_SCRIPT = "$o=Get-CimInstance Win32_OperatingSystem;" +
    "$c=(Get-CimInstance Win32_Processor|Measure-Object LoadPercentage -Average).Average;" +
    "$d=@(Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=3'|ForEach-Object{@{n=$_.DeviceID;t=[int64]$_.Size;f=[int64]$_.FreeSpace}});" +
    // g: tên card màn hình kèm VRAM. WMI AdapterRAM chỉ có 32 bit (tối đa 4 GB) nên ưu tiên giá trị 64 bit trong registry của driver
    // (HardwareInformation.qwMemorySize), dùng AdapterRAM làm dự phòng khi nhỏ hơn 4 GB.
    "$vr=@{};try{Get-ChildItem 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}' -ErrorAction SilentlyContinue|ForEach-Object{$p=Get-ItemProperty $_.PSPath -ErrorAction SilentlyContinue;$q=$p.'HardwareInformation.qwMemorySize';if($q -is [byte[]]){$q=[BitConverter]::ToInt64(([byte[]]($q+(,0*8)))[0..7],0)};if($p.DriverDesc -and $q){$vr[[string]$p.DriverDesc]=[int64]$q}}}catch{};" +
    "$g=@(Get-CimInstance Win32_VideoController|ForEach-Object{$n=[string]$_.Name;if($n -and $n -notmatch 'Remote Display'){$v=[int64]$vr[$n];if($v -le 0){$a=[int64]$_.AdapterRAM;if($a -gt 0 -and $a -lt 4290000000){$v=$a}};if($v -gt 0){$gb=[math]::Round($v/1GB,1);\"$n ($gb GB)\"}else{$n}}});" +
    // dr: bảo vệ thời gian thực, da: tuổi mẫu virus (ngày), dm: chế độ chạy (Normal/Passive...) của Windows Defender
    "$s=@{};try{$m=Get-MpComputerStatus;$s.dr=[bool]$m.RealTimeProtectionEnabled;$s.da=[int]$m.AntivirusSignatureAge;$s.dm=[string]$m.AMRunningMode}catch{};" +
    // bl: BitLocker ổ C: (0 = chưa bảo vệ, 1 = đang bảo vệ, 2 = không rõ). Không có trên Windows Home
    "try{$v=Get-CimInstance -Namespace root/CIMV2/Security/MicrosoftVolumeEncryption -ClassName Win32_EncryptableVolume -Filter \"DriveLetter='C:'\";if($v){$s.bl=[int]$v.ProtectionStatus}}catch{};" +
    // rb: đang chờ khởi động lại để hoàn tất cập nhật
    "$s.rb=[bool]((Test-Path 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Component Based Servicing\\RebootPending')-or(Test-Path 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\WindowsUpdate\\Auto Update\\RebootRequired'));" +
    // cn: tên CPU, cc: số nhân vật lý, ct: số luồng (cộng dồn nếu máy có nhiều CPU)
    "$p=@(Get-CimInstance Win32_Processor);$cn=[string]$p[0].Name;$cc=($p|Measure-Object NumberOfCores -Sum).Sum;$ct=($p|Measure-Object NumberOfLogicalProcessors -Sum).Sum;" +
    "@{c=[int]$c;cn=$cn;cc=[int]$cc;ct=[int]$ct;mt=[int64]$o.TotalVisibleMemorySize*1024;mf=[int64]$o.FreePhysicalMemory*1024;" +
    "u=[int64]((Get-Date)-$o.LastBootUpTime).TotalSeconds;d=$d;g=$g;s=$s}|ConvertTo-Json -Compress -Depth 4";

function parseWindows(text) {
    var s = String(text), a = s.indexOf('{'), b = s.lastIndexOf('}');
    if (a < 0 || b <= a) return null;
    var j = JSON.parse(s.substring(a, b + 1));
    var d = j.d == null ? [] : (Array.isArray(j.d) ? j.d : [j.d]);
    var g = j.g == null ? [] : (Array.isArray(j.g) ? j.g : [j.g]);
    return { c: Number(j.c), cn: String(j.cn == null ? '' : j.cn).replace(/\s+/g, ' ').trim().slice(0, 80), cc: Number(j.cc) || 0, ct: Number(j.ct) || 0, mt: Number(j.mt) || 0, mf: Number(j.mf) || 0, u: Number(j.u) || 0, d: d.slice(0, 8), g: cleanGpuList(g), s: (j.s && typeof j.s === 'object') ? j.s : {} };
}

// ---------- Điều phối ----------
function collect(parent) {
    if (running) return;
    running = true;
    var mesh = getMesh(parent), guard = null;
    function finish(data) {
        try { if (guard) clearTimeout(guard); } catch (e) { }
        running = false;
        if (!data || !mesh) return;
        try {
            data.action = 'plugin'; data.plugin = PLUGIN; data.pluginaction = 'metrics';
            mesh.SendCommand(data);
        } catch (e) { }
    }
    guard = setTimeout(function () { running = false; }, 60000); // chống kẹt cờ nếu tiến trình con treo
    try {
        var plat = process.platform;
        if (plat === 'win32') {
            var root = (process.env && process.env['windir']) || 'C:\\Windows';
            exec(root + '\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
                ['powershell', '-NoProfile', '-NonInteractive', '-NoLogo', '-Command', '-'], [WIN_SCRIPT], 30000,
                function (out) { var r = null; try { r = out ? parseWindows(out) : null; } catch (e) { } finish(r); });
        } else if (plat === 'linux') {
            exec('/bin/sh', ['sh'], LINUX_LINES, 20000,
                function (out) { var r = null; try { r = out ? parseLinux(out) : null; } catch (e) { } finish(r); });
        } else { finish(null); } // macOS và hệ khác: chưa hỗ trợ
    } catch (e) { finish(null); }
}

function consoleaction(args, rights, sessionid, parent) {
    try {
        var act = args && (args.pluginaction || (args._ && args._[1]));
        if (act === 'collect') collect(parent);
    } catch (e) { }
}

module.exports = { consoleaction: consoleaction, _t: { parseLinux: parseLinux, parseWindows: parseWindows, LINUX_LINES: LINUX_LINES, WIN_SCRIPT: WIN_SCRIPT, collect: collect } };
