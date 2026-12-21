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
var runStart = 0;          // lúc bắt đầu lượt đọc hiện tại: nếu cờ running kẹt quá lâu (hẹn giờ không chạy) thì collect() tự reset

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
        try { if (child.stdin && typeof child.stdin.on === 'function') child.stdin.on('error', function () { }); } catch (e) { }   // ghi vào tiến trình đã thoát thì bỏ qua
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

// ---------- Nhóm số liệu ----------
// Server xin theo nhóm (trường "groups" của lệnh collect), agent chỉ đọc và gửi nhóm được xin:
//   f = đổi liên tục (CPU %, RAM, uptime)
//   w = đổi chậm (ổ đĩa, chờ khởi động lại; Linux: tường lửa). Defender do server lấy từ bản ghi node
//   s = tĩnh (tên CPU, card màn hình, màn hình, loại máy, BitLocker)
function normGroups(g) {
    var out = '', k, src = String(g == null ? 'fws' : g);
    var all = 'fws';
    for (k = 0; k < all.length; k++) if (src.indexOf(all.charAt(k)) >= 0) out += all.charAt(k);
    return out || 'fws';
}

// ---------- Linux ----------
var LINUX_PARTS = {
    f: [
        'echo C1 $(head -n1 /proc/stat)',
        'sleep 1',
        'echo C2 $(head -n1 /proc/stat)',
        "echo M $(grep -E '^(MemTotal|MemAvailable):' /proc/meminfo | tr -s ' ' | tr '\\n' ' ')",
        "echo U $(cut -d' ' -f1 /proc/uptime)"
    ],
    w: [
        'if [ -f /var/run/reboot-required ]; then echo R 1; else echo R 0; fi',
        "df -P -B1 2>/dev/null | grep '^/dev/' | grep -v '^/dev/loop' | sed 's/^/D /'",
        // Tường lửa: F ufw | firewalld | iptables | nftables | none | ?  (? = agent không chạy bằng root nên không đọc được)
        // iptables / nftables chỉ tính là bật khi chain INPUT có chính sách hoặc luật DROP/REJECT (luật ACCEPT-only, fail2ban, docker không tính).
        "fw=none; if [ \"$(id -u)\" != 0 ]; then fw='?'; " +
            "elif command -v ufw >/dev/null 2>&1 && ufw status 2>/dev/null | grep -qi '^Status: active'; then fw=ufw; " +
            "elif command -v firewall-cmd >/dev/null 2>&1 && [ \"$(firewall-cmd --state 2>/dev/null)\" = running ]; then fw=firewalld; " +
            "elif command -v iptables >/dev/null 2>&1 && iptables -S INPUT 2>/dev/null | grep -Eq '^-P INPUT (DROP|REJECT)|^-A INPUT .*-j (DROP|REJECT)'; then fw=iptables; " +
            "elif command -v nft >/dev/null 2>&1 && nft list ruleset 2>/dev/null | awk '/^[[:space:]]*chain /{c=0} /hook input/{c=1} c && /(drop|reject)/{f=1} END{exit !f}'; then fw=nftables; fi; echo F \"$fw\""
    ],
    s: [
        "echo K $(grep -m1 -E '^(model name|Hardware|Model)' /proc/cpuinfo | cut -d: -f2)",   // tên CPU
        'echo T $(nproc 2>/dev/null)',                                                         // số luồng
        // X: số nhân vật lý = số cặp (physical_package_id, core_id) khác nhau (không cần lscpu; CPU lai P/E như i5-1235U vẫn đúng)
        'echo X $(for c in /sys/devices/system/cpu/cpu[0-9]*; do echo "$(cat $c/topology/physical_package_id 2>/dev/null)-$(cat $c/topology/core_id 2>/dev/null)"; done | sort -u | wc -l)',
        "if command -v lspci >/dev/null 2>&1; then lspci -mm 2>/dev/null | awk -F'\"' '/\"(VGA|3D|Display)[^\"]*\"/{print \"G \" $4 \" \" $6}'; else for u in /sys/class/drm/card[0-9]/device/uevent; do [ -r \"$u\" ] && grep -E '^(PCI_ID|DRIVER)=' \"$u\" | tr '\\n' ' ' | sed 's/^/G /;s/$/\\n/'; done; fi",
        "if command -v nvidia-smi >/dev/null 2>&1; then nvidia-smi --query-gpu=name,memory.total --format=csv,noheader,nounits 2>/dev/null | sed 's/^/N /'; fi",
        'for f in /sys/class/drm/card[0-9]/device/mem_info_vram_total; do [ -r "$f" ] && echo "V $(cat "$f")"; done; true',
        "echo H $(cat /sys/class/dmi/id/chassis_type 2>/dev/null)",                            // loại khung máy (SMBIOS)
        "echo B $(ls -d /sys/class/power_supply/BAT* 2>/dev/null | wc -l)",                    // số pin
        "echo W $(cat /sys/class/dmi/id/sys_vendor /sys/class/dmi/id/product_name 2>/dev/null | tr '\\n' ' ')",  // hãng + model (nhận diện máy ảo)
        "echo Y $(grep -c -m1 '^flags.*hypervisor' /proc/cpuinfo 2>/dev/null)",                 // cờ hypervisor
        // E <cổng> <128 byte đầu của EDID dạng hex>. Lưu ý: tệp edid trong sysfs luôn báo kích thước 0 nên không dùng [ -s ]; cổng không cắm màn hình thì đọc ra rỗng
        "for e in /sys/class/drm/card[0-9]*-*/edid; do [ -r \"$e\" ] || continue; h=$(head -c 128 \"$e\" 2>/dev/null | od -An -v -tx1 | tr -d ' \\n'); [ -n \"$h\" ] && echo \"E $(basename $(dirname \"$e\")) $h\"; done; true"
    ]
};

function linuxLines(groups) {
    var g = normGroups(groups), out = [], k;
    for (k = 0; k < g.length; k++) out = out.concat(LINUX_PARTS[g.charAt(k)]);
    return out;
}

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


function parseLinux(text, groups) {
    var g = normGroups(groups);
    var res = { c: -1, mt: 0, mf: 0, u: 0, d: [], g: [], mo: [], ft: '', cn: '', cc: 0, ct: 0, rb: null, fw: '' }, ch = [], bt = 0, vmTxt = '', hyp = 0, c1 = null, c2 = null, seen = {}, gpuRaw = [], nv = [], vr = [];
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
        } else if (l.indexOf('X ') === 0) {
            res.cc = Number(l.substring(2)) || 0;
        } else if (l.indexOf('U ') === 0) {
            res.u = Math.floor(parseFloat(l.substring(2)) || 0);
        } else if (l.indexOf('R ') === 0) {
            res.rb = l.substring(2).trim() === '1';       // Debian/Ubuntu/Mint: có tệp reboot-required
        } else if (l.indexOf('F ') === 0) {
            m = /^F\s+(ufw|firewalld|iptables|nftables|none|\?)\s*$/.exec(l);
            if (m) res.fw = m[1];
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
    // Chỉ trả đúng các nhóm được xin
    var out = { groups: g };
    if (g.indexOf('f') >= 0) { out.c = res.c; out.mt = res.mt; out.mf = res.mf; out.u = res.u; }
    if (g.indexOf('w') >= 0) { out.d = res.d; out.s = { rb: res.rb === true }; if (res.fw) out.s.fw = res.fw; }
    if (g.indexOf('s') >= 0) { out.cn = res.cn; out.cc = res.cc; out.ct = res.ct; out.g = res.g; out.mo = res.mo; out.ft = res.ft; }
    return out;
}

// ---------- Windows (PowerShell, đọc từ stdin, một dòng duy nhất) ----------
// $r = kết quả, $s = trạng thái bảo mật. Mỗi nhóm chỉ ghi các trường của nhóm đó.
var WIN_PARTS = {
    f: "$o=Get-CimInstance Win32_OperatingSystem;" +
       "$c=(Get-CimInstance Win32_Processor|Measure-Object LoadPercentage -Average).Average;" +
       "$r.c=[int]$c;$r.mt=[int64]$o.TotalVisibleMemorySize*1024;$r.mf=[int64]$o.FreePhysicalMemory*1024;" +
       // u: thời gian bật máy (giây). LastBootUpTime không đổi khi tắt máy bằng Shut down nếu bật Fast Startup (chỉ Restart mới đổi), nên nếu máy đã "chạy" quá 6 giờ
       // thì lấy thêm sự kiện khởi động gần nhất trong nhật ký System (Kernel-Boot 27: có cả khi khởi động nhanh; EventLog 6005: dịch vụ nhật ký khởi động) và dùng mốc mới hơn.
       // Máy vừa khởi động thật (< 6 giờ) thì bỏ qua truy vấn nhật ký cho nhẹ. Không có sự kiện hoặc lỗi thì giữ LastBootUpTime như cũ.
       "$b=$o.LastBootUpTime;" +
       "if(((Get-Date)-$b).TotalSeconds -gt 21600){try{$e=Get-WinEvent -FilterHashtable @{LogName='System';ProviderName='Microsoft-Windows-Kernel-Boot','EventLog';Id=27,6005} -MaxEvents 1 -ErrorAction Stop;if($e.TimeCreated -gt $b){$b=$e.TimeCreated}}catch{}};" +
       "$r.u=[int64]((Get-Date)-$b).TotalSeconds;",
    w: "$r.d=@(Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=3'|ForEach-Object{@{n=$_.DeviceID;t=[int64]$_.Size;f=[int64]$_.FreeSpace}});" +
       // Defender: từ v1.0.46 không đọc trên agent nữa (Get-MpComputerStatus nặng nhất); server lấy từ bản ghi node của MeshCentral (n.defender, n.av)
       // rb: đang chờ khởi động lại để hoàn tất cập nhật
       "$s.rb=[bool]((Test-Path 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Component Based Servicing\\RebootPending')-or(Test-Path 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\WindowsUpdate\\Auto Update\\RebootRequired'));",
    s: // g: tên card màn hình kèm VRAM. WMI AdapterRAM chỉ có 32 bit (tối đa 4 GB) nên ưu tiên giá trị 64 bit trong registry của driver
       // (HardwareInformation.qwMemorySize), dùng AdapterRAM làm dự phòng khi nhỏ hơn 4 GB.
       "$vr=@{};try{Get-ChildItem 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}' -ErrorAction SilentlyContinue|ForEach-Object{$p=Get-ItemProperty $_.PSPath -ErrorAction SilentlyContinue;$q=$p.'HardwareInformation.qwMemorySize';if($q -is [byte[]]){$q=[BitConverter]::ToInt64(([byte[]]($q+(,0*8)))[0..7],0)};if($p.DriverDesc -and $q){$vr[[string]$p.DriverDesc]=[int64]$q}}}catch{};" +
       "$r.g=@(Get-CimInstance Win32_VideoController|ForEach-Object{$n=[string]$_.Name;if($n -and $n -notmatch 'Remote Display'){$v=[int64]$vr[$n];if($v -le 0){$a=[int64]$_.AdapterRAM;if($a -gt 0 -and $a -lt 4290000000){$v=$a}};if($v -gt 0){$gb=[math]::Round($v/1GB,1);\"$n ($gb GB)\"}else{$n}}});" +
       // bl: BitLocker ổ C: (0 = chưa bảo vệ, 1 = đang bảo vệ, 2 = không rõ). Không có trên Windows Home
       "try{$v=Get-CimInstance -Namespace root/CIMV2/Security/MicrosoftVolumeEncryption -ClassName Win32_EncryptableVolume -Filter \"DriveLetter='C:'\";if($v){$s.bl=[int]$v.ProtectionStatus}}catch{};" +
       // mo: màn hình đang kết nối (WmiMonitorID: hãng / model / serial / năm SX; BasicDisplayParams: kích thước cm; ConnectionParams: cổng kết nối).
       // Chạy dưới tài khoản SYSTEM của agent vẫn đọc được. Máy ảo / máy không có màn hình thì danh sách rỗng.
       "$mo=@();try{$f={param($a) -join @($a|Where-Object{$_ -ne 0}|ForEach-Object{[char]$_})};" +
       "$bp=@{};Get-CimInstance -Namespace root/wmi -ClassName WmiMonitorBasicDisplayParams -ErrorAction SilentlyContinue|ForEach-Object{$bp[[string]$_.InstanceName]=$_};" +
       "$cp=@{};Get-CimInstance -Namespace root/wmi -ClassName WmiMonitorConnectionParams -ErrorAction SilentlyContinue|ForEach-Object{$cp[[string]$_.InstanceName]=$_};" +
       "$mo=@(Get-CimInstance -Namespace root/wmi -ClassName WmiMonitorID -ErrorAction SilentlyContinue|Where-Object{$_.Active}|ForEach-Object{$k=[string]$_.InstanceName;$w=0;$h=0;if($bp[$k]){$w=[int]$bp[$k].MaxHorizontalImageSize;$h=[int]$bp[$k].MaxVerticalImageSize};$z=0;if($w -gt 0 -and $h -gt 0){$z=[math]::Round([math]::Sqrt($w*$w+$h*$h)/2.54,1)};$t=-1;if($cp[$k]){$t=[int64]$cp[$k].VideoOutputTechnology};@{m=(& $f $_.ManufacturerName);n=(& $f $_.UserFriendlyName);s=(& $f $_.SerialNumberID);y=[int]$_.YearOfManufacture;z=$z;t=$t}});$r.mo=$mo}catch{};" +
       // ch: chassis type (SMBIOS), bt: số pin, vm: máy ảo, pt: PCSystemType (2 = Mobile) -> phân loại Desktop/Laptop ở classifyType
       "$ch=@();$bt=0;$vm=$false;$pt=0;try{$cs=Get-CimInstance Win32_ComputerSystem;$pt=[int]$cs.PCSystemType;$vm=[bool](([string]$cs.Manufacturer+' '+[string]$cs.Model) -match 'Virtual|VMware|KVM|QEMU|Xen|Bochs|Parallels|innotek|Red Hat')}catch{};" +
       "try{$ch=@((Get-CimInstance Win32_SystemEnclosure).ChassisTypes|ForEach-Object{[int]$_})}catch{};try{$bt=@(Get-CimInstance Win32_Battery).Count}catch{};" +
       "$r.ch=$ch;$r.bt=[int]$bt;$r.vm=$vm;$r.pt=$pt;" +
       // cn: tên CPU, cc: số nhân vật lý, ct: số luồng (cộng dồn nếu máy có nhiều CPU)
       "$p=@(Get-CimInstance Win32_Processor);$r.cn=[string]$p[0].Name;$r.cc=[int]($p|Measure-Object NumberOfCores -Sum).Sum;$r.ct=[int]($p|Measure-Object NumberOfLogicalProcessors -Sum).Sum;"
};

// Script Windows NGUYÊN VĂN của v1.0.37 (một tiến trình, một gói) - chế độ 'single'
var WIN_LEGACY = "$o=Get-CimInstance Win32_OperatingSystem;$c=(Get-CimInstance Win32_Processor|Measure-Object LoadPercentage -Average).Average;$d=@(Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=3'|ForEach-Object{@{n=$_.DeviceID;t=[int64]$_.Size;f=[int64]$_.FreeSpace}});$vr=@{};try{Get-ChildItem 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}' -ErrorAction SilentlyContinue|ForEach-Object{$p=Get-ItemProperty $_.PSPath -ErrorAction SilentlyContinue;$q=$p.'HardwareInformation.qwMemorySize';if($q -is [byte[]]){$q=[BitConverter]::ToInt64(([byte[]]($q+(,0*8)))[0..7],0)};if($p.DriverDesc -and $q){$vr[[string]$p.DriverDesc]=[int64]$q}}}catch{};$g=@(Get-CimInstance Win32_VideoController|ForEach-Object{$n=[string]$_.Name;if($n -and $n -notmatch 'Remote Display'){$v=[int64]$vr[$n];if($v -le 0){$a=[int64]$_.AdapterRAM;if($a -gt 0 -and $a -lt 4290000000){$v=$a}};if($v -gt 0){$gb=[math]::Round($v/1GB,1);\"$n ($gb GB)\"}else{$n}}});$s=@{};try{if((Get-Service WinDefend -ErrorAction Stop).Status -eq 'Running'){$m=Get-MpComputerStatus -ErrorAction Stop;$s.dr=[bool]$m.RealTimeProtectionEnabled;$s.da=[int]$m.AntivirusSignatureAge;$s.dm=[string]$m.AMRunningMode}}catch{};try{$v=Get-CimInstance -Namespace root/CIMV2/Security/MicrosoftVolumeEncryption -ClassName Win32_EncryptableVolume -Filter \"DriveLetter='C:'\";if($v){$s.bl=[int]$v.ProtectionStatus}}catch{};$s.rb=[bool]((Test-Path 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Component Based Servicing\\RebootPending')-or(Test-Path 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\WindowsUpdate\\Auto Update\\RebootRequired'));$mo=@();try{$f={param($a) -join @($a|Where-Object{$_ -ne 0}|ForEach-Object{[char]$_})};$bp=@{};Get-CimInstance -Namespace root/wmi -ClassName WmiMonitorBasicDisplayParams -ErrorAction SilentlyContinue|ForEach-Object{$bp[[string]$_.InstanceName]=$_};$cp=@{};Get-CimInstance -Namespace root/wmi -ClassName WmiMonitorConnectionParams -ErrorAction SilentlyContinue|ForEach-Object{$cp[[string]$_.InstanceName]=$_};$mo=@(Get-CimInstance -Namespace root/wmi -ClassName WmiMonitorID -ErrorAction SilentlyContinue|Where-Object{$_.Active}|ForEach-Object{$k=[string]$_.InstanceName;$w=0;$h=0;if($bp[$k]){$w=[int]$bp[$k].MaxHorizontalImageSize;$h=[int]$bp[$k].MaxVerticalImageSize};$z=0;if($w -gt 0 -and $h -gt 0){$z=[math]::Round([math]::Sqrt($w*$w+$h*$h)/2.54,1)};$t=-1;if($cp[$k]){$t=[int64]$cp[$k].VideoOutputTechnology};@{m=(& $f $_.ManufacturerName);n=(& $f $_.UserFriendlyName);s=(& $f $_.SerialNumberID);y=[int]$_.YearOfManufacture;z=$z;t=$t}})}catch{};$ch=@();$bt=0;$vm=$false;$pt=0;try{$cs=Get-CimInstance Win32_ComputerSystem;$pt=[int]$cs.PCSystemType;$vm=[bool](([string]$cs.Manufacturer+' '+[string]$cs.Model) -match 'Virtual|VMware|KVM|QEMU|Xen|Bochs|Parallels|innotek|Red Hat')}catch{};try{$ch=@((Get-CimInstance Win32_SystemEnclosure).ChassisTypes|ForEach-Object{[int]$_})}catch{};try{$bt=@(Get-CimInstance Win32_Battery).Count}catch{};$p=@(Get-CimInstance Win32_Processor);$cn=[string]$p[0].Name;$cc=($p|Measure-Object NumberOfCores -Sum).Sum;$ct=($p|Measure-Object NumberOfLogicalProcessors -Sum).Sum;@{c=[int]$c;mo=$mo;ch=$ch;bt=[int]$bt;vm=$vm;pt=$pt;cn=$cn;cc=[int]$cc;ct=[int]$ct;mt=[int64]$o.TotalVisibleMemorySize*1024;mf=[int64]$o.FreePhysicalMemory*1024;u=[int64]((Get-Date)-$o.LastBootUpTime).TotalSeconds;d=$d;g=$g;s=$s}|ConvertTo-Json -Compress -Depth 4";

function winScript(groups) {
    if (groups === 'fws') return WIN_LEGACY;
    var g = normGroups(groups), out = '$ProgressPreference=\'SilentlyContinue\';$r=@{};$s=@{};', k;
    for (k = 0; k < g.length; k++) out += WIN_PARTS[g.charAt(k)];
    return out + 'if($s.Count -gt 0){$r.s=$s};$r|ConvertTo-Json -Compress -Depth 4';
}

function parseWindows(text, groups) {
    var g = normGroups(groups);
    var s = String(text), a = s.indexOf('{'), b = s.lastIndexOf('}');
    if (a < 0 || b <= a) return null;
    var j = JSON.parse(s.substring(a, b + 1)), sx = (j.s && typeof j.s === 'object') ? j.s : {}, out = { groups: g }, k;
    function arr(v) { return v == null ? [] : (Array.isArray(v) ? v : [v]); }
    function pickS(keys) { var o = {}, q; for (q = 0; q < keys.length; q++) if (sx[keys[q]] != null) o[keys[q]] = sx[keys[q]]; return o; }
    if (g.indexOf('f') >= 0) {
        out.c = Number(j.c); out.mt = Number(j.mt) || 0; out.mf = Number(j.mf) || 0; out.u = Number(j.u) || 0;
    }
    if (g.indexOf('w') >= 0) {
        out.d = arr(j.d).slice(0, 8);
        out.s = pickS(['dr', 'da', 'dm', 'rb']);
    }
    if (g.indexOf('s') >= 0) {
        var mo = arr(j.mo), mon = [], q;
        for (q = 0; q < mo.length && mon.length < 8; q++) {
            if (!mo[q] || typeof mo[q] !== 'object') continue;
            mon.push({ m: String(mo[q].m || '').slice(0, 3), n: String(mo[q].n || '').trim().slice(0, 40), s: String(mo[q].s || '').trim().slice(0, 24),
                       y: Number(mo[q].y) || 0, z: Number(mo[q].z) || 0, t: connWin(mo[q].t) });
        }
        if (j.mo !== undefined) out.mo = mon;   // đọc WMI lỗi thì không gửi trường này để server giữ danh sách cũ
        out.ft = classifyType(arr(j.ch), j.bt, j.vm === true, j.pt);
        out.cn = String(j.cn == null ? '' : j.cn).replace(/\s+/g, ' ').trim().slice(0, 80);
        out.cc = Number(j.cc) || 0; out.ct = Number(j.ct) || 0;
        out.g = cleanGpuList(arr(j.g));
        k = pickS(['bl']);
        if (k.bl != null) { out.s = out.s || {}; out.s.bl = k.bl; }
    }
    return out;
}

// ---------- Điều phối ----------
// Mỗi nhóm (f / w / s) chạy bằng một tiến trình riêng và gửi về server ngay khi xong, lần lượt f -> w -> s.
// Nhờ vậy một nhóm chậm hoặc lỗi (WMI treo, Defender tắt...) không làm mất dữ liệu của nhóm khác.
// Nhóm lỗi hoặc quá hạn thì gửi thông báo lỗi {groups, err} để server ghi lại phục vụ chẩn đoán.
var queue = '';            // nhóm đang chờ chạy (không trùng lặp, đúng thứ tự f, w, s)
var cur = '';              // nhóm đang chạy
var wantAll = false;       // có yêu cầu kiểu cũ (không có 'groups'): chạy cả ba nhóm trong một tiến trình và gửi một gói

function send(mesh, data) {
    if (!mesh) return;
    try { data.action = 'plugin'; data.plugin = PLUGIN; data.pluginaction = 'metrics'; mesh.SendCommand(data); } catch (e) { }
}

function runOne(parent, g) {
    var mesh = getMesh(parent), guard = null, over = false;
    function finish(data, why) {
        if (over) return; over = true;
        cur = '';
        try { if (guard) clearTimeout(guard); } catch (e) { }
        running = false;
        send(mesh, data || { groups: g, err: why || 'fail' });
        next(parent);
    }
    guard = setTimeout(function () { finish(null, 'guard'); }, 60000);   // chống kẹt cờ nếu tiến trình con treo
    try {
        var plat = process.platform;
        if (plat === 'win32') {
            var root = (process.env && process.env['windir']) || 'C:\\Windows';
            exec(root + '\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
                ['powershell', '-NoProfile', '-NonInteractive', '-NoLogo', '-Command', '-'], [winScript(g)], 45000,
                function (out) {
                    var r = null, why = out ? 'parse' : 'timeout';
                    try { r = out ? parseWindows(out, g) : null; } catch (e) { why = 'parse'; }
                    finish(r, why);
                });
        } else if (plat === 'linux') {
            exec('/bin/sh', ['sh'], linuxLines(g), 20000,
                function (out) {
                    var r = null, why = out ? 'parse' : 'timeout';
                    try { r = out ? parseLinux(out, g) : null; } catch (e) { why = 'parse'; }
                    finish(r, why);
                });
        } else { finish(null, 'unsupported'); } // macOS và hệ khác: chưa hỗ trợ
    } catch (e) { finish(null, 'exception'); }
}

function next(parent) {
    if (running) return;
    if (wantAll) { wantAll = false; running = true; cur = 'A'; runStart = Date.now(); runOne(parent, 'fws'); return; }
    if (!queue) return;
    var g = queue.charAt(0);
    queue = queue.substring(1);
    running = true; cur = g; runStart = Date.now();
    runOne(parent, g);
}

function collect(parent, groups) {
    // Tự chữa: một lượt đọc tối đa 45s (guard 60s). Quá 100s mà cờ vẫn kẹt nghĩa là hẹn giờ đã mất: reset để agent không im lặng mãi, và báo server 'reset' để ghi lại
    if (running && runStart && Date.now() - runStart > 100000) { running = false; cur = ''; queue = ''; wantAll = false; send(getMesh(parent), { groups: 'f', err: 'reset' }); }
    if (groups == null) { if (cur !== 'A') wantAll = true; next(parent); return; }   // server ở chế độ 'single'
    var g = normGroups(groups), k, add = '';
    for (k = 0; k < g.length; k++) if (queue.indexOf(g.charAt(k)) < 0 && g.charAt(k) !== cur) add += g.charAt(k);   // đang chạy chính nhóm đó thì không xếp thêm
    if (!add) return;
    queue = normGroups(queue + add);
    if (!queue.length) return;
    next(parent);
}

function consoleaction(args, rights, sessionid, parent) {
    try {
        var act = args && (args.pluginaction || (args._ && args._[1]));
        // args.groups do server gửi (f/w/s); gõ tay "plugin itdashboard collect" thì lấy đủ cả ba nhóm
        if (act === 'collect') collect(parent, args && args.groups);
    } catch (e) { }
}

module.exports = { consoleaction: consoleaction, _t: { normGroups: normGroups, classifyType: classifyType, parseEdid: parseEdid, parseLinux: parseLinux, parseWindows: parseWindows, linuxLines: linuxLines, winScript: winScript, LINUX_PARTS: LINUX_PARTS, WIN_PARTS: WIN_PARTS, collect: collect } };
