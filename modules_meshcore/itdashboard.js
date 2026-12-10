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
    'for f in /sys/class/drm/card[0-9]/device/mem_info_vram_total; do [ -r "$f" ] && echo "V $(cat "$f")"; done; true',
    // E <cổng> <128 byte đầu của EDID dạng hex>. Lưu ý: tệp edid trong sysfs luôn báo kích thước 0 nên không dùng [ -s ]; cổng không cắm màn hình thì đọc ra rỗng
    "echo H $(cat /sys/class/dmi/id/chassis_type 2>/dev/null)",                            // loại khung máy (SMBIOS)
    "echo B $(ls -d /sys/class/power_supply/BAT* 2>/dev/null | wc -l)",                    // số pin
    "echo W $(cat /sys/class/dmi/id/sys_vendor /sys/class/dmi/id/product_name 2>/dev/null | tr '\\n' ' ')",  // hãng + model (nhận diện máy ảo)
    "echo Y $(grep -c -m1 '^flags.*hypervisor' /proc/cpuinfo 2>/dev/null)",                 // cờ hypervisor
    "for e in /sys/class/drm/card[0-9]*-*/edid; do [ -r \"$e\" ] || continue; h=$(head -c 128 \"$e\" 2>/dev/null | od -An -v -tx1 | tr -d ' \\n'); [ -n \"$h\" ] && echo \"E $(basename $(dirname \"$e\")) $h\"; done; true"
];

// Giải mã EDID (hex) -> { m: mã hãng 3 chữ, n: tên model, s: số serial, y: năm sản xuất, z: kích thước chéo (inch) }
function parseEdid(hex) {
    hex = String(hex || '').replace(/[^0-9a-fA-F]/g, '');
    if (hex.length < 256) return null;
    var b = [], i;
    for (i = 0; i < 128; i++) b.push(parseInt(hex.substr(i * 2, 2), 16));
    if (b[0] !== 0 || b[1] !== 0xFF || b[7] !== 0) return null;          // sai phần đầu EDID
    var v = (b[8] << 8) | b[9], mfr = '';
    mfr += String.fromCharCode(64 + ((v >> 10) & 31)) + String.fromCharCode(64 + ((v >> 5) & 31)) + String.fromCharCode(64 + (v & 31));
    function txt(o) { var s = '', k, ch; for (k = 5; k < 18; k++) { ch = b[o + k]; if (ch === 0x0A || ch === 0) break; s += String.fromCharCode(ch); } return s.trim(); }
    var name = '', serial = '', o;
    for (o = 54; o <= 108; o += 18) {
        if (b[o] === 0 && b[o + 1] === 0 && b[o + 2] === 0) {
            if (b[o + 3] === 0xFC) name = txt(o);
            else if (b[o + 3] === 0xFF) serial = txt(o);
        }
    }
    if (!serial) { var sn = (b[12] | (b[13] << 8) | (b[14] << 16) | (b[15] << 24)) >>> 0; if (sn) serial = String(sn); }
    var w = b[21], h = b[22], z = (w > 0 && h > 0) ? Math.round(Math.sqrt(w * w + h * h) / 2.54 * 10) / 10 : 0;   // byte 21/22: cm
    return { m: mfr, n: name, s: serial, y: (b[17] > 0 && b[16] !== 0xFF) ? 1990 + b[17] : 0, z: z };
}

// Phân loại loại máy từ chassis type (SMBIOS), số pin, cờ máy ảo, PCSystemType (Windows): 'laptop' | 'desktop' | 'vm' | ''
function classifyType(ch, bt, vm, pt) {
    var lap = { 8: 1, 9: 1, 10: 1, 11: 1, 12: 1, 14: 1, 18: 1, 21: 1, 30: 1, 31: 1, 32: 1 };
    var desk = { 3: 1, 4: 1, 5: 1, 6: 1, 7: 1, 13: 1, 15: 1, 16: 1, 24: 1, 35: 1, 36: 1 };
    var i, n, hasDesk = false;
    if (vm) return 'vm';
    if (Number(pt) === 2) return 'laptop';                       // PCSystemType 2 = Mobile
    ch = Array.isArray(ch) ? ch : [];
    for (i = 0; i < ch.length; i++) { n = Number(ch[i]); if (lap[n]) return 'laptop'; if (desk[n]) hasDesk = true; }
    if (hasDesk) return 'desktop';
    return (Number(bt) > 0) ? 'laptop' : '';                      // chassis "Other/Unknown": có pin thì coi là laptop
}

// Tên cổng DRM ("card0-HDMI-A-1", "card0-eDP-1", "card1-DP-2"...) -> loại kết nối
function connName(port) {
    var p = String(port || '');
    if (/-eDP-|-LVDS-|-DSI-/.test(p)) return 'Nội bộ';
    if (/-DP-/.test(p)) return 'DisplayPort';
    if (/-HDMI-/.test(p)) return 'HDMI';
    if (/-DVI-/.test(p)) return 'DVI';
    if (/-VGA-/.test(p)) return 'VGA';
    return '';
}

// Windows: D3DKMDT_VIDEO_OUTPUT_TECHNOLOGY -> loại kết nối
function connWin(n) {
    n = Number(n);
    if (n === 0) return 'VGA';
    if (n === 4) return 'DVI';
    if (n === 5) return 'HDMI';
    if (n === 10) return 'DisplayPort';
    if (n === 6 || n === 11 || n === 13 || n === 2147483648) return 'Nội bộ';
    if (n === 15) return 'Miracast';
    return '';
}

function cpuTimes(line) {
    var p = line.trim().split(/\s+/), n = [], i;
    for (i = 2; i < p.length && n.length < 8; i++) n.push(Number(p[i]) || 0);
    var total = 0; for (i = 0; i < n.length; i++) total += n[i];
    return { total: total, idle: (n[3] || 0) + (n[4] || 0) }; // idle + iowait
}

function parseLinux(text) {
    var res = { c: -1, mt: 0, mf: 0, u: 0, d: [], g: [], mo: [], ft: '', cn: '', cc: 0, ct: 0 }, ch = [], bt = 0, vmTxt = '', hyp = 0, c1 = null, c2 = null, seen = {}, gpuRaw = [], nv = [], vr = [];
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
        } else if (l.indexOf('H ') === 0) {
            ch.push(Number(l.substring(2)) || 0);
        } else if (l.indexOf('B ') === 0) {
            bt = Number(l.substring(2)) || 0;
        } else if (l.indexOf('W ') === 0) {
            vmTxt = l.substring(2);
        } else if (l.indexOf('Y ') === 0) {
            hyp = Number(l.substring(2)) || 0;
        } else if (l.indexOf('E ') === 0) {            // EDID của một cổng đang cắm màn hình
            m = /^E\s+(\S+)\s+([0-9a-fA-F]+)/.exec(l);
            if (m && res.mo.length < 8) {
                var ed = parseEdid(m[2]);
                if (ed) { ed.t = connName(m[1]); res.mo.push(ed); }
            }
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
    res.ft = classifyType(ch, bt, hyp > 0 || /Virtual|VMware|KVM|QEMU|Xen|Bochs|Parallels|innotek|Red Hat/i.test(vmTxt), 0);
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
    // Chỉ hỏi Defender khi dịch vụ WinDefend đang chạy (tắt / dùng AV khác thì Get-MpComputerStatus lỗi hoặc chậm, làm cả lượt thu thập quá hạn)
    // dr: bảo vệ thời gian thực, da: tuổi mẫu virus (ngày), dm: chế độ chạy (Normal/Passive...) của Windows Defender
    "$s=@{};try{if((Get-Service WinDefend -ErrorAction Stop).Status -eq 'Running'){$m=Get-MpComputerStatus -ErrorAction Stop;$s.dr=[bool]$m.RealTimeProtectionEnabled;$s.da=[int]$m.AntivirusSignatureAge;$s.dm=[string]$m.AMRunningMode}}catch{};" +
    // bl: BitLocker ổ C: (0 = chưa bảo vệ, 1 = đang bảo vệ, 2 = không rõ). Không có trên Windows Home
    "try{$v=Get-CimInstance -Namespace root/CIMV2/Security/MicrosoftVolumeEncryption -ClassName Win32_EncryptableVolume -Filter \"DriveLetter='C:'\";if($v){$s.bl=[int]$v.ProtectionStatus}}catch{};" +
    // rb: đang chờ khởi động lại để hoàn tất cập nhật
    "$s.rb=[bool]((Test-Path 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Component Based Servicing\\RebootPending')-or(Test-Path 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\WindowsUpdate\\Auto Update\\RebootRequired'));" +
    // mo: màn hình đang kết nối (WmiMonitorID: hãng / model / serial / năm SX; BasicDisplayParams: kích thước cm; ConnectionParams: cổng kết nối).
    // Chạy dưới tài khoản SYSTEM của agent vẫn đọc được. Máy ảo / máy không có màn hình thì danh sách rỗng.
    "$mo=@();try{$f={param($a) -join @($a|Where-Object{$_ -ne 0}|ForEach-Object{[char]$_})};" +
    "$bp=@{};Get-CimInstance -Namespace root/wmi -ClassName WmiMonitorBasicDisplayParams -ErrorAction SilentlyContinue|ForEach-Object{$bp[[string]$_.InstanceName]=$_};" +
    "$cp=@{};Get-CimInstance -Namespace root/wmi -ClassName WmiMonitorConnectionParams -ErrorAction SilentlyContinue|ForEach-Object{$cp[[string]$_.InstanceName]=$_};" +
    "$mo=@(Get-CimInstance -Namespace root/wmi -ClassName WmiMonitorID -ErrorAction SilentlyContinue|Where-Object{$_.Active}|ForEach-Object{$k=[string]$_.InstanceName;$w=0;$h=0;if($bp[$k]){$w=[int]$bp[$k].MaxHorizontalImageSize;$h=[int]$bp[$k].MaxVerticalImageSize};$z=0;if($w -gt 0 -and $h -gt 0){$z=[math]::Round([math]::Sqrt($w*$w+$h*$h)/2.54,1)};$t=-1;if($cp[$k]){$t=[int64]$cp[$k].VideoOutputTechnology};@{m=(& $f $_.ManufacturerName);n=(& $f $_.UserFriendlyName);s=(& $f $_.SerialNumberID);y=[int]$_.YearOfManufacture;z=$z;t=$t}})}catch{};" +
    // ch: chassis type (SMBIOS), bt: số pin, vm: máy ảo, pt: PCSystemType (2 = Mobile) -> phân loại Desktop/Laptop ở classifyType
    "$ch=@();$bt=0;$vm=$false;$pt=0;try{$cs=Get-CimInstance Win32_ComputerSystem;$pt=[int]$cs.PCSystemType;$vm=[bool](([string]$cs.Manufacturer+' '+[string]$cs.Model) -match 'Virtual|VMware|KVM|QEMU|Xen|Bochs|Parallels|innotek|Red Hat')}catch{};" +
    "try{$ch=@((Get-CimInstance Win32_SystemEnclosure).ChassisTypes|ForEach-Object{[int]$_})}catch{};try{$bt=@(Get-CimInstance Win32_Battery).Count}catch{};" +
    // cn: tên CPU, cc: số nhân vật lý, ct: số luồng (cộng dồn nếu máy có nhiều CPU)
    "$p=@(Get-CimInstance Win32_Processor);$cn=[string]$p[0].Name;$cc=($p|Measure-Object NumberOfCores -Sum).Sum;$ct=($p|Measure-Object NumberOfLogicalProcessors -Sum).Sum;" +
    "@{c=[int]$c;mo=$mo;ch=$ch;bt=[int]$bt;vm=$vm;pt=$pt;cn=$cn;cc=[int]$cc;ct=[int]$ct;mt=[int64]$o.TotalVisibleMemorySize*1024;mf=[int64]$o.FreePhysicalMemory*1024;" +
    "u=[int64]((Get-Date)-$o.LastBootUpTime).TotalSeconds;d=$d;g=$g;s=$s}|ConvertTo-Json -Compress -Depth 4";

function parseWindows(text) {
    var s = String(text), a = s.indexOf('{'), b = s.lastIndexOf('}');
    if (a < 0 || b <= a) return null;
    var j = JSON.parse(s.substring(a, b + 1));
    var d = j.d == null ? [] : (Array.isArray(j.d) ? j.d : [j.d]);
    var g = j.g == null ? [] : (Array.isArray(j.g) ? j.g : [j.g]);
    var mo = j.mo == null ? [] : (Array.isArray(j.mo) ? j.mo : [j.mo]), mon = [], q;
    for (q = 0; q < mo.length && mon.length < 8; q++) {
        if (!mo[q] || typeof mo[q] !== 'object') continue;
        mon.push({ m: String(mo[q].m || '').slice(0, 3), n: String(mo[q].n || '').trim().slice(0, 40), s: String(mo[q].s || '').trim().slice(0, 24),
                   y: Number(mo[q].y) || 0, z: Number(mo[q].z) || 0, t: connWin(mo[q].t) });
    }
    var chs = j.ch == null ? [] : (Array.isArray(j.ch) ? j.ch : [j.ch]);
    return { c: Number(j.c), mo: mon, ft: classifyType(chs, j.bt, j.vm === true, j.pt), cn: String(j.cn == null ? '' : j.cn).replace(/\s+/g, ' ').trim().slice(0, 80), cc: Number(j.cc) || 0, ct: Number(j.ct) || 0, mt: Number(j.mt) || 0, mf: Number(j.mf) || 0, u: Number(j.u) || 0, d: d.slice(0, 8), g: cleanGpuList(g), s: (j.s && typeof j.s === 'object') ? j.s : {} };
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
                ['powershell', '-NoProfile', '-NonInteractive', '-NoLogo', '-Command', '-'], [WIN_SCRIPT], 45000,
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

module.exports = { consoleaction: consoleaction, _t: { classifyType: classifyType, parseEdid: parseEdid, parseLinux: parseLinux, parseWindows: parseWindows, LINUX_LINES: LINUX_LINES, WIN_SCRIPT: WIN_SCRIPT, collect: collect } };
