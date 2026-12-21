/**
 * IT Dashboard - plugin cho MeshCentral
 *
 * - Trang dashboard: /pluginadmin.ashx?pin=itdashboard&user=1
 * - Dữ liệu JSON  : /pluginadmin.ashx?pin=itdashboard&data=1
 *
 * Đăng nhập, phiên và phân quyền do MeshCentral xử lý. Người dùng thường chỉ thấy
 * thiết bị mà họ có quyền; biểu đồ lịch sử (toàn hệ thống) chỉ dành cho admin toàn quyền.
 *
 * Cấu hình tùy chọn trong config.json của MeshCentral:
 *   "settings": { "plugins": { "enabled": true,
 *       "itdashboard": { "offlineDays": 7, "sampleMinutes": 5, "keepDays": 7, "metricsMinutes": 10, "workHours": "08:00-17:00", "workDays": [1,2,3,4,5,6], "utcOffsetMinutes": 420 } } }
 *
 * metricsMinutes: chu kỳ (phút) yêu cầu agent gửi CPU / RAM / uptime (nhóm f). Đặt 0 để tắt.
 * collectMode: "groups" (mặc định từ v1.0.46: chia 3 nhóm f / w / s theo lịch riêng) hoặc "single" (như v1.0.37: một script đủ mọi số liệu mỗi chu kỳ).
 * staticDays (mặc định [1,4] = thứ Hai và thứ Năm), staticAt ("14:00"): lịch thu nhóm tĩnh (CPU, card, màn hình, BitLocker); slowAt ("13:30"): lịch hằng ngày của nhóm đổi chậm (ổ đĩa).
 * spreadMinutes (mặc định 60): mỗi máy bị lệch một khoảng riêng (theo hash id) trong ngần này phút sau mốc slowAt / staticAt để các máy không cùng chạy một lúc.
 * collectUntil (mặc định "16:00"): quá giờ này không xin nhóm đổi chậm / tĩnh nữa (khối văn phòng hết giờ 16:30); máy đã có dữ liệu thì để hôm sau, máy chưa có dữ liệu nhóm đó thì vẫn được thu.
 *
 * Giờ làm việc và máy "luôn bật" (phân biệt tắt máy bình thường với mất kết nối bất thường):
 *   workHours (mặc định "08:00-17:00"), workDays (0 = Chủ nhật ... 6 = Thứ bảy; mặc định [1,2,3,4,5,6] tức thứ Hai đến thứ Bảy),
 *   utcOffsetMinutes (múi giờ dùng để tính giờ làm việc; mặc định 420 = UTC+7),
 *   alwaysOnMinutes (mặc định 3): máy gắn thẻ always-on / luon-bat / 24x7 offline quá số phút này thì báo bất thường,
 *   officeOfflineMinutes (mặc định 5): máy văn phòng rớt mạng trong giờ làm việc quá số phút này thì báo bất thường,
 *   endGraceMinutes (mặc định 30): tắt máy trong khoảng này trước giờ tan làm vẫn coi là bình thường,
 *   restartGraceMinutes (mặc định 15): bỏ qua biến động ngay sau khi MeshCentral khởi động lại,
 *   alwaysOnTags: danh sách thẻ bổ sung được coi là máy luôn bật.
 * Phần chạy trên agent nằm ở modules_meshcore/itdashboard.js (MeshCentral tự nạp vào agent khi khởi động).
 */
"use strict";

module.exports.itdashboard = function (parent) {
    var obj = {};
    obj.parent = parent;             // plugin handler
    obj.meshServer = parent.parent;  // MeshCentral server

    var fs = require('fs');
    var path = require('path');

    // ---- Phần chạy trên trình duyệt: nút mở dashboard (hàm được chuyển nguyên văn xuống web UI) ----
    // Muốn bỏ nút nổi này: đổi dòng dưới thành  obj.exports = [];
    obj.exports = ['onWebUIStartupEnd'];
    obj.onWebUIStartupEnd = function () {
        try {
            if (document.getElementById('dashboardLink')) return;
            var KEY = 'dashboardPos';
            var DEF_X = 1325, DEF_Y = 107; // vị trí mặc định (px tính từ mép trái / mép trên); màn hình nhỏ hơn thì tự dịch vào trong khung nhìn
            var a = document.createElement('a');
            a.id = 'dashboardLink';
            a.href = 'pluginadmin.ashx?pin=itdashboard';
            a.target = '_blank';
            a.rel = 'noopener';
            a.title = 'Bấm để mở. Giữ chuột và kéo để đổi vị trí.';
            a.textContent = 'DASHBOARD';
            a.draggable = false;
            a.style.cssText = 'position:fixed;z-index:1000;padding:8px 14px;border-radius:6px;background:#1d5f8c;color:#fff;' +
                'font:600 13px/1.2 "Segoe UI",system-ui,sans-serif;text-decoration:none;white-space:nowrap;' +
                'box-shadow:0 1px 4px rgba(0,0,0,.35);cursor:grab;touch-action:none;user-select:none;-webkit-user-select:none';
            document.body.appendChild(a);

            // Giữ nút luôn nằm trong khung nhìn (kể cả khi đổi cỡ cửa sổ)
            function clamp() {
                var r = a.getBoundingClientRect();
                var x = Math.min(Math.max(0, r.left), Math.max(0, window.innerWidth - r.width));
                var y = Math.min(Math.max(0, r.top), Math.max(0, window.innerHeight - r.height));
                a.style.left = x + 'px'; a.style.top = y + 'px';
                a.style.right = 'auto'; a.style.bottom = 'auto';
            }

            // Khôi phục vị trí đã lưu, nếu chưa có thì đặt góc dưới bên phải
            var saved = null;
            try { saved = JSON.parse(localStorage.getItem(KEY)); } catch (ignore) { }
            if (saved && typeof saved.x === 'number' && typeof saved.y === 'number') {
                a.style.left = saved.x + 'px'; a.style.top = saved.y + 'px';
                clamp();
            } else {
                a.style.left = DEF_X + 'px'; a.style.top = DEF_Y + 'px';
                clamp();
            }

            var drag = null, moved = false;
            a.addEventListener('pointerdown', function (e) {
                if (e.button != null && e.button !== 0) return;
                var r = a.getBoundingClientRect();
                drag = { px: e.clientX, py: e.clientY, x: r.left, y: r.top };
                moved = false;
                try { a.setPointerCapture(e.pointerId); } catch (ignore) { }
            });
            a.addEventListener('pointermove', function (e) {
                if (!drag) return;
                var dx = e.clientX - drag.px, dy = e.clientY - drag.py;
                if (!moved && Math.abs(dx) < 5 && Math.abs(dy) < 5) return; // chưa đủ xa thì vẫn coi là bấm
                moved = true;
                a.style.cursor = 'grabbing';
                a.style.left = (drag.x + dx) + 'px'; a.style.top = (drag.y + dy) + 'px';
                a.style.right = 'auto'; a.style.bottom = 'auto';
                clamp();
            });
            function endDrag() {
                if (!drag) return;
                drag = null;
                a.style.cursor = 'grab';
                if (moved) {
                    var r = a.getBoundingClientRect();
                    try { localStorage.setItem(KEY, JSON.stringify({ x: Math.round(r.left), y: Math.round(r.top) })); } catch (ignore) { }
                }
            }
            a.addEventListener('pointerup', endDrag);
            a.addEventListener('pointercancel', endDrag);
            // Vừa kéo xong thì không mở dashboard
            a.addEventListener('click', function (e) {
                if (moved) { e.preventDefault(); e.stopPropagation(); moved = false; }
            });
            // Bấm đúp: đưa nút về góc dưới bên phải và xóa vị trí đã lưu
            a.addEventListener('dblclick', function (e) {
                e.preventDefault();
                a.style.left = DEF_X + 'px'; a.style.top = DEF_Y + 'px';
                clamp();
                try { localStorage.removeItem(KEY); } catch (ignore) { }
            });
            // Bàn phím: Alt + phím mũi tên để dịch nút (Shift = bước lớn)
            a.addEventListener('keydown', function (e) {
                if (!e.altKey) return;
                var step = e.shiftKey ? 80 : 20, r = a.getBoundingClientRect(), x = r.left, y = r.top;
                if (e.key === 'ArrowLeft') x -= step; else if (e.key === 'ArrowRight') x += step;
                else if (e.key === 'ArrowUp') y -= step; else if (e.key === 'ArrowDown') y += step;
                else return;
                e.preventDefault();
                a.style.left = x + 'px'; a.style.top = y + 'px'; a.style.right = 'auto'; a.style.bottom = 'auto';
                clamp();
                r = a.getBoundingClientRect();
                try { localStorage.setItem(KEY, JSON.stringify({ x: Math.round(r.left), y: Math.round(r.top) })); } catch (ignore) { }
            });
            window.addEventListener('resize', function () { if (a.style.left && a.style.left !== 'auto') clamp(); });
        } catch (e) { }
    };

    // ---- Cấu hình ----
    function parseWork(v) {
        var m = /^\s*(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})\s*$/.exec(String(v == null ? '' : v));
        if (m) {
            var a = Number(m[1]) * 60 + Number(m[2]), b = Number(m[3]) * 60 + Number(m[4]);
            if (Number(m[1]) < 24 && Number(m[3]) < 24 && Number(m[2]) < 60 && Number(m[4]) < 60 && a < b) return [a, b];
        }
        return [8 * 60, 17 * 60];
    }
    // "HH:MM" -> số phút từ 00:00 (giờ địa phương theo utcOffsetMinutes); sai định dạng thì dùng mặc định
    function parseHM(v, def) {
        var m = /^\s*(\d{1,2}):(\d{2})\s*$/.exec(String(v == null ? '' : v));
        if (m && Number(m[1]) < 24 && Number(m[2]) < 60) return Number(m[1]) * 60 + Number(m[2]);
        return def;
    }
    function parseDays(v) {
        var out = [];
        if (Array.isArray(v)) v.forEach(function (d) { d = Number(d); if (d === Math.floor(d) && d >= 0 && d <= 6 && out.indexOf(d) < 0) out.push(d); });
        return out.length ? out.sort() : [1, 2, 3, 4, 5, 6];
    }
    // Chuẩn hóa thẻ để so khớp: "Luôn bật" -> "luon-bat", "Always-On" -> "always-on"
    function normTag(t) {
        return String(t).toLowerCase().replace(/đ/g, 'd').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
    }
    function parseTags(v) {
        var out = ['always-on', 'luon-bat', '24x7'];
        if (Array.isArray(v)) v.forEach(function (t) { t = normTag(t); if (t && out.indexOf(t) < 0) out.push(t); });
        return out;
    }
    function getCfg() {
        var c = {};
        try {
            var p = obj.meshServer.config.settings.plugins || {};
            c = p.itdashboard || p.itDashboard || {};
        } catch (e) { }
        function num(v, d, min, max) { v = Number(v); return (isFinite(v) && v >= min && v <= max) ? v : d; }
        return {
            offlineDays: num(c.offlineDays != null ? c.offlineDays : c.offlinedays, 7, 1, 365),
            sampleMinutes: num(c.sampleMinutes != null ? c.sampleMinutes : c.sampleminutes, 5, 1, 60),
            keepDays: num(c.keepDays != null ? c.keepDays : c.keepdays, 7, 1, 30),
            metricsMinutes: num(c.metricsMinutes != null ? c.metricsMinutes : c.metricsminutes, 10, 0, 1440),
            utcOffsetMinutes: num(c.utcOffsetMinutes, 420, -720, 840),
            collectMode: (c.collectMode === 'single') ? 'single' : 'groups',   // 'groups' (mặc định từ v1.0.46): chia 3 nhóm theo lịch riêng; 'single': như v1.0.37, mỗi lần xin đủ mọi số liệu trong một tiến trình
            slowAt: parseHM(c.slowAt, 13 * 60 + 30),       // nhóm đổi chậm (ổ đĩa, Defender, chờ khởi động lại, tường lửa Linux): mỗi ngày lúc này
            staticAt: parseHM(c.staticAt, 14 * 60),   // nhóm tĩnh (CPU, card màn hình, màn hình, loại máy, BitLocker): mỗi ngày lúc này
            staticDays: (Array.isArray(c.staticDays) && c.staticDays.length) ? parseDays(c.staticDays) : [1, 4],   // ngày trong tuần thu nhóm tĩnh (0 = Chủ nhật): mặc định thứ Hai và thứ Năm
            spreadMinutes: num(c.spreadMinutes, 60, 0, 600),
            collectUntil: parseHM(c.collectUntil, 16 * 60),   // quá giờ này không xin nhóm w / s nữa (máy đã có dữ liệu)
            work: parseWork(c.workHours),
            workDays: parseDays(c.workDays),
            alwaysOnMinutes: num(c.alwaysOnMinutes, 3, 1, 1440),
            officeOfflineMinutes: num(c.officeOfflineMinutes, 5, 1, 1440),
            endGraceMinutes: num(c.endGraceMinutes, 30, 0, 240),
            restartGraceMinutes: num(c.restartGraceMinutes, 15, 0, 120),
            alwaysOnTags: parseTags(c.alwaysOnTags)
        };
    }

    // ---- Trạng thái lưu file: lịch sử số máy online + thời điểm đổi trạng thái ----
    // hist: [thời điểm, số online, tổng, [chỉ số các máy offline]]; ids/first: bảng chỉ số máy và thời điểm thấy máy lần đầu
    // (dùng để tính biểu đồ riêng cho từng người dùng theo các thiết bị họ được xem)
    var state = { v: 2, hist: [], since: {}, starts: [], ids: [], first: [] };
    var idIndex = {};
    var startedAt = Date.now(); // thời điểm plugin (cùng MeshCentral) khởi động
    var statePath = path.join(obj.meshServer.datapath || __dirname, 'itdashboard-state.json');
    try {
        var raw = JSON.parse(fs.readFileSync(statePath, 'utf8'));
        if (raw && Array.isArray(raw.hist)) state.hist = raw.hist;
        if (raw && raw.since && typeof raw.since === 'object') state.since = raw.since;
        if (raw && Array.isArray(raw.ids) && Array.isArray(raw.first) && raw.ids.length === raw.first.length) { state.ids = raw.ids; state.first = raw.first; }
        if (raw && Array.isArray(raw.starts)) state.starts = raw.starts.filter(function (t) { return typeof t === 'number' && isFinite(t); });
    } catch (e) { /* lần chạy đầu chưa có file */ }

    state.ids.forEach(function (id, i) { idIndex[id] = i; });
    function nodeIdx(id, now) {
        var i = idIndex[id];
        if (i === undefined) { i = state.ids.length; state.ids.push(id); state.first.push(now); idIndex[id] = i; }
        return i;
    }

    function saveState() {
        try {
            var tmp = statePath + '.tmp';
            fs.writeFileSync(tmp, JSON.stringify(state));
            fs.renameSync(tmp, statePath);
        } catch (e) { /* không ghi được thì bỏ qua, dashboard vẫn chạy */ }
    }

    // ---- Số liệu tài nguyên do agent gửi về: CPU, RAM, ổ đĩa, uptime ----
    // mx[nodeid] = { t: thời điểm server nhận, cn/cc/ct: tên CPU / số nhân / số luồng, mo: màn hình [{m,n,s,y,z,t}], c: CPU %, mt/mf: RAM tổng/trống (byte), u: uptime (giây), d: [{n, t, f}] }
    var mx = {};
    var mxPath = path.join(obj.meshServer.datapath || __dirname, 'itdashboard-metrics.json');
    try {
        var rawMx = JSON.parse(fs.readFileSync(mxPath, 'utf8'));
        if (rawMx && rawMx.m && typeof rawMx.m === 'object') mx = rawMx.m;
        Object.keys(mx).forEach(function (id) { var r = mx[id]; if (r && r.t) { r.tf = r.tf || r.t; r.tw = r.tw || r.t; r.ts = r.ts || r.t; } });
    } catch (e) { /* chưa có file */ }
    var mxTimer = null;
    var resets = {};   // resets[id] = { n, t }: số lần agent tự reset cờ kẹt (err 'reset') và lần cuối, để chẩn đoán
    var mxErr = {};   // mxErr[id][nhóm] = { t, m }: lần cuối agent báo lỗi / quá hạn khi đọc nhóm đó (chỉ trong bộ nhớ, để chẩn đoán)
    var mxStat = { sent: 0, received: 0, errors: 0, lastReceived: 0 }; // chỉ để chẩn đoán (đếm từ lúc server khởi động)
    function saveMxSoon() {
        if (mxTimer) return;
        mxTimer = setTimeout(function () {
            mxTimer = null;
            try {
                var cutoff = Date.now() - 400 * 86400000;   // giữ lâu để máy offline vẫn còn dữ liệu tĩnh gần nhất
                Object.keys(mx).forEach(function (id) { if (!mx[id] || !(mx[id].t > cutoff)) delete mx[id]; });
                var tmp = mxPath + '.tmp';
                fs.writeFileSync(tmp, JSON.stringify({ v: 1, m: mx }));
                fs.renameSync(tmp, mxPath);
            } catch (e) { }
        }, 30000);
        if (mxTimer.unref) mxTimer.unref();
    }
    function numIn(v, min, max) { v = Number(v); return (isFinite(v) && v >= min && v <= max) ? Math.round(v) : null; }
    // Dữ liệu từ agent là đầu vào không tin cậy: ép kiểu, giới hạn khoảng giá trị và độ dài
    function cleanMetrics(c) {
        var o = { t: Date.now(), c: numIn(c.c, 0, 100), mt: numIn(c.mt, 0, 1e15), mf: numIn(c.mf, 0, 1e15), u: numIn(c.u, 0, 3e8), d: [] };
        if (o.mt != null && o.mf != null && o.mf > o.mt) o.mf = o.mt;
        // cn: tên CPU (tối đa 80 ký tự, bỏ ký tự điều khiển); cc: số nhân vật lý; ct: số luồng
        o.cn = String(c.cn == null ? '' : c.cn).replace(/[^\x20-\x7E\u00A0-\uFFFF]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);
        o.cc = numIn(c.cc, 0, 1024); o.ct = numIn(c.ct, 0, 4096);
        // g: tên card màn hình (tối đa 4, mỗi tên tối đa 80 ký tự, bỏ ký tự điều khiển và trùng lặp)
        o.g = [];
        (Array.isArray(c.g) ? c.g : []).forEach(function (n) {
            if (o.g.length >= 4) return;
            n = String(n == null ? '' : n).replace(/[^\x20-\x7E\u00A0-\uFFFF]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);
            if (n && o.g.indexOf(n) < 0) o.g.push(n);
        });
        // mo: màn hình đang kết nối (tối đa 8). m: mã hãng 3 chữ, n: model, s: serial, y: năm SX, z: kích thước chéo (inch), t: loại cổng
        o.ft = (c.ft === 'laptop' || c.ft === 'desktop' || c.ft === 'vm') ? c.ft : '';   // loại máy
        o.mo = [];
        var clr = function (v, n) { return String(v == null ? '' : v).replace(/[^\x20-\x7E]/g, '').replace(/\s+/g, ' ').trim().slice(0, n); };
        (Array.isArray(c.mo) ? c.mo : []).slice(0, 8).forEach(function (x) {
            if (!x || typeof x !== 'object') return;
            var y = numIn(x.y, 1990, 2100), z = Number(x.z);
            var mon = { m: clr(x.m, 3).toUpperCase(), n: clr(x.n, 40), s: clr(x.s, 24), y: y || 0, z: (isFinite(z) && z >= 3 && z <= 200) ? Math.round(z * 10) / 10 : 0, t: clr(x.t, 16) };
            if (mon.m || mon.n || mon.s) o.mo.push(mon);
        });
        // s: trạng thái bảo mật mở rộng (Defender, BitLocker, chờ khởi động lại, tường lửa Linux). Chỉ nhận khóa có mặt, đúng kiểu và đúng khoảng giá trị
        var s = (c.s && typeof c.s === 'object') ? c.s : {};
        o.s = {};
        if (typeof s.dr === 'boolean') o.s.dr = s.dr;
        if (numIn(s.da, 0, 36500) != null) o.s.da = numIn(s.da, 0, 36500);
        if (typeof s.dm === 'string' && s.dm.replace(/[^\x20-\x7E]/g, '').slice(0, 24)) o.s.dm = s.dm.replace(/[^\x20-\x7E]/g, '').slice(0, 24);
        if (s.bl === 0 || s.bl === 1 || s.bl === 2) o.s.bl = s.bl;
        if (typeof s.rb === 'boolean') o.s.rb = s.rb;
        if (['ufw', 'firewalld', 'iptables', 'nftables', 'none', '?'].indexOf(s.fw) >= 0) o.s.fw = s.fw;   // tường lửa Linux
        (Array.isArray(c.d) ? c.d : []).slice(0, 8).forEach(function (x) {
            if (!x || typeof x !== 'object') return;
            var t = numIn(x.t, 1, 1e16), f = numIn(x.f, 0, 1e16), n = String(x.n == null ? '' : x.n).replace(/[^\x20-\x7E]/g, '').slice(0, 40);
            if (!n || t == null || f == null) return;
            o.d.push({ n: n, t: t, f: f > t ? t : f });
        });
        return o;
    }
    // Nhóm số liệu: f = đổi liên tục, w = đổi chậm, s = tĩnh. Agent cũ không gửi 'groups' thì coi là đủ cả ba nhóm.
    function normG(g) { var o = '', k; g = String(g == null ? 'fws' : g); for (k = 0; k < 3; k++) if (g.indexOf('fws'.charAt(k)) >= 0) o += 'fws'.charAt(k); return o || 'fws'; }
    var GROUP_FIELDS = { f: ['c', 'mt', 'mf', 'u'], w: ['d'], s: ['cn', 'cc', 'ct', 'g', 'mo', 'ft'] };
    var GROUP_S = { w: ['dr', 'da', 'dm', 'rb', 'fw'], s: ['bl'] };
    // Chỉ ghi đè các trường thuộc nhóm vừa nhận, giữ nguyên nhóm khác; mỗi nhóm có mốc thời gian riêng (tf / tw / ts)
    // Dữ liệu tĩnh / đổi chậm chỉ bị thay khi agent đọc được giá trị hợp lệ mới: đọc lỗi hoặc rỗng thì giữ giá trị gần nhất.
    function mergeMetrics(prev, inc, g, raw) {
        var now = inc.t, o = {}, k, q, key;
        prev = prev || {};
        Object.keys(prev).forEach(function (kk) { o[kk] = prev[kk]; });
        o.s = {}; if (prev.s) Object.keys(prev.s).forEach(function (kk) { o.s[kk] = prev.s[kk]; });
        for (k = 0; k < g.length; k++) {
            key = g.charAt(k);
            if (key === 'f') {
                o.c = inc.c; o.mt = inc.mt; o.mf = inc.mf; o.u = inc.u;
            } else if (key === 'w') {
                if (inc.d && inc.d.length) o.d = inc.d; else if (!o.d) o.d = [];
                GROUP_S.w.forEach(function (f) { if (inc.s && inc.s[f] !== undefined) o.s[f] = inc.s[f]; else delete o.s[f]; });   // Defender tắt / dịch vụ dừng: bỏ giá trị cũ
            } else if (key === 's') {
                if (inc.cn) o.cn = inc.cn;
                if (inc.cc > 0) o.cc = inc.cc;
                if (inc.ct > 0) o.ct = inc.ct;
                if (inc.g && inc.g.length) o.g = inc.g;
                if (inc.ft) o.ft = inc.ft;
                if (raw && Array.isArray(raw.mo)) o.mo = inc.mo;        // agent báo rõ danh sách màn hình (kể cả rỗng = đã rút hết)
                if (inc.s && inc.s.bl !== undefined) o.s.bl = inc.s.bl;  // đọc BitLocker lỗi thì giữ giá trị cũ
            }
            o['t' + key] = now;
        }
        o.t = now;
        return o;
    }
    // MeshCentral gọi hàm này khi agent gửi {action:'plugin', plugin:'itdashboard', ...}
    obj.serveraction = function (command, myparent, grandparent) {
        try {
            if (!command || command.pluginaction !== 'metrics') return;
            var id = myparent && myparent.dbNodeKey;            // chỉ nhận từ kết nối agent, danh tính lấy từ kết nối chứ không từ nội dung gói tin
            if (typeof id !== 'string' || id.indexOf('node/') !== 0) return;
            if (command.err) {   // agent đọc nhóm này thất bại: chỉ ghi nhận, không đụng dữ liệu cũ
                var eg = normG(command.groups), me = mxErr[id] || (mxErr[id] = {}), ek;
                for (ek = 0; ek < eg.length; ek++) me[eg.charAt(ek)] = { t: Date.now(), m: String(command.err).replace(/[^\w.-]/g, '').slice(0, 20) };
                if (command.err === 'reset') { var rs = resets[id] || (resets[id] = { n: 0, t: 0 }); rs.n++; rs.t = Date.now(); }
                mxStat.errors++;
                return;
            }
            var gg = normG(command.groups);
            mx[id] = mergeMetrics(mx[id], cleanMetrics(command), gg, command);
            if (mxErr[id]) { var ci; for (ci = 0; ci < gg.length; ci++) delete mxErr[id][gg.charAt(ci)]; }
            mxStat.received++; mxStat.lastReceived = Date.now();
            var mm = miss[id]; if (mm) { var mk; for (mk = 0; mk < gg.length; mk++) mm[gg.charAt(mk)] = 0; }   // đọc được rồi thì thôi lùi lịch
            saveMxSoon();
        } catch (e) { }
    };
    // ask[id] = { f, w, s }: lần cuối server xin từng nhóm (để không xin dồn dập khi agent chưa trả lời)
    var ask = {};
    // miss[id] = { w, s }: số lần liên tiếp đã xin nhóm đó mà agent chưa trả lời hoặc báo lỗi (để lùi lịch, xem BACKOFF_MIN)
    var miss = {};
    function requestMetrics(agent, id, groups) {
        try {
            if (!agent || typeof agent.send !== 'function') return;
            var msg = { action: 'plugin', plugin: 'itdashboard', pluginaction: 'collect' };
            if (getCfg().collectMode === 'groups') msg.groups = groups; else groups = 'fws';   // chế độ single: không gửi 'groups' (agent chạy đủ mọi nhóm một lượt)
            agent.send(JSON.stringify(msg));
            mxStat.sent++;
            if (id) {
                var a = ask[id] || (ask[id] = {}), ms = miss[id] || (miss[id] = {}), mo = mx[id] || {}, now = Date.now(), k, gk, isG = getCfg().collectMode === 'groups';
                for (k = 0; k < groups.length; k++) {
                    gk = groups.charAt(k);
                    if (isG && a[gk] && a[gk] > (mo['t' + gk] || 0)) ms[gk] = (ms[gk] || 0) + 1;   // lần xin trước chưa có kết quả (nhóm f cũng đếm để thấy máy im lặng, nhưng chỉ w / s dùng để lùi lịch)
                    a[gk] = now;
                }
            }
        } catch (e) { }
    }
    // Mốc gần nhất (UTC ms) đã qua của giờ hh:mm theo múi giờ utcOffsetMinutes
    function lastBoundary(now, hm, off) {
        var local = now + off * 60000, day = Math.floor(local / 86400000) * 86400000, b = day + hm * 60000;
        if (b > local) b -= 86400000;
        return b - off * 60000;
    }
    // Hash ổn định của id máy -> số trong [0,1): dùng để rải lịch, tránh cả đội máy cùng chạy một lúc
    function nodeHash(id) { var h = 7, i; id = String(id); for (i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0; return (h % 1000) / 1000; }
    // Mốc gần nhất đã qua của giờ hh:mm vào một trong các ngày `days` (0 = Chủ nhật), theo múi giờ off
    function lastWeekdayBoundary(now, hm, off, days) {
        var b = lastBoundary(now, hm, off), k;
        for (k = 0; k < 8; k++) {
            if (days.indexOf(new Date(b + off * 60000).getUTCDay()) >= 0) return b;
            b -= 86400000;
        }
        return b;
    }
    var BACKOFF_MIN = [5, 30, 120, 1440];   // chờ bao lâu mới xin lại nhóm w / s mà lần trước agent chưa trả lời hoặc báo lỗi: 5 phút, 30 phút, 2 giờ, rồi 24 giờ
    // Chế độ 'groups': các nhóm cần xin cho máy này lúc now. connect = true khi máy vừa kết nối (luôn xin nhóm f).
    //  f: mỗi metricsMinutes phút.
    //  w: mỗi ngày sau mốc slowAt; s: vào các ngày staticDays sau mốc staticAt. Mỗi máy lệch một khoảng riêng (nodeHash * spreadMinutes) sau mốc.
    //  Máy chưa có dữ liệu nhóm đó thì xin ngay. Xin hụt thì lùi lịch theo BACKOFF_MIN thay vì thử lại liên tục.
    function dueGroups(id, now, cfg, connect) {
        var m = mx[id] || {}, a = ask[id] || (ask[id] = {}), ms = miss[id] || {}, g = '', iv = cfg.metricsMinutes * 60000;
        var h = nodeHash(id), sp = cfg.spreadMinutes * 60000, k, key, b, t, wait, lm = (((Math.floor(now / 60000) + cfg.utcOffsetMinutes) % 1440) + 1440) % 1440;
        if (iv > 0) {
            if (!a.f && !connect) a.f = now - iv + Math.floor(h * iv);   // lần xin đầu không qua đường kết nối: rải đều trong chu kỳ
            if (connect || now - (a.f || 0) >= iv) g += 'f';
        }
        for (k = 0; k < 2; k++) {
            key = k === 0 ? 'w' : 's';
            b = (key === 'w') ? lastBoundary(now, cfg.slowAt, cfg.utcOffsetMinutes) : lastWeekdayBoundary(now, cfg.staticAt, cfg.utcOffsetMinutes, cfg.staticDays);
            t = m['t' + key] || 0;
            if (t && lm >= cfg.collectUntil) continue;   // quá collectUntil: máy đã có dữ liệu thì để hôm sau (lúc khối văn phòng sắp hết giờ không chạy việc nặng)
            if (t && !(t < b && now >= b + h * sp)) continue;   // chưa có dữ liệu: xin ngay; có rồi: chỉ xin khi đã qua mốc cộng độ lệch riêng của máy
            wait = BACKOFF_MIN[Math.min(ms[key] || 0, BACKOFF_MIN.length - 1)] * 60000;
            if (a[key] && now - a[key] < wait) continue;
            g += key;
        }
        return g;
    }
    // Agent vừa kết nối xong: sau ít giây xin nhóm f, và nhóm w / s nếu đang cần (chế độ single thì xin đủ ba nhóm)
    obj.hook_agentCoreIsStable = function (myparent, gp) {
        try {
            if (getCfg().metricsMinutes <= 0) return;
            var id = myparent && myparent.dbNodeKey;
            var t = setTimeout(function () {
                try {
                    var cfg = getCfg(), g;
                    if (cfg.collectMode !== 'groups') g = 'fws';
                    else g = (typeof id === 'string') ? dueGroups(id, Date.now(), cfg, true) : 'f';
                    if (g) {
                        requestMetrics(myparent, id, g);
                        // Sau khi MeshCentral khởi động lại, mọi agent kết nối cùng lúc nên nhóm f sẽ cùng một pha mãi mãi: dời lần xin f kế tiếp theo hash của máy (2-10 phút sau, với chu kỳ 10 phút)
                        if (cfg.collectMode === 'groups' && cfg.metricsMinutes > 0 && typeof id === 'string' && g.indexOf('f') >= 0 && ask[id]) {
                            var ivm = cfg.metricsMinutes * 60000;
                            ask[id].f = Date.now() - ivm + Math.floor((0.2 + 0.8 * nodeHash(id)) * ivm);
                        }
                    }
                } catch (e) { }
            }, 15000);
            if (t.unref) t.unref();
        } catch (e) { }
    };
    var collectorStarted = false;
    // Mỗi phút xét từng agent đang online (xem dueGroups). Chế độ single: chỉ xin đủ ba nhóm mỗi metricsMinutes phút.
    function startCollector() {
        if (collectorStarted) return; collectorStarted = true;
        if (getCfg().metricsMinutes <= 0) return;
        var iv = setInterval(function () {
            try {
                var cfg = getCfg(), now = Date.now(), wsa = (obj.meshServer.webserver && obj.meshServer.webserver.wsagents) || {};
                Object.keys(wsa).forEach(function (id) {
                    var g = '';
                    if (cfg.collectMode === 'groups') g = dueGroups(id, now, cfg, false);
                    else if (cfg.metricsMinutes > 0 && now - ((ask[id] || {}).f || 0) >= cfg.metricsMinutes * 60000) g = 'f';
                    if (g) requestMetrics(wsa[id], id, g);
                });
            } catch (e) { }
        }, 60000);
        if (iv.unref) iv.unref();
    }

    // ---- Thời điểm kết nối cuối: MeshCentral lưu trong bản ghi 'lastconnect' (_id = 'lc' + nodeid) ----
    // Chỉ là bổ sung: lỗi thì bỏ qua, dashboard vẫn chạy với dữ liệu sẵn có.
    function attachLastConnect(nodes, next) {
        var done = false;
        function go(docs) {
            if (done) return; done = true;
            try {
                var map = {};
                (Array.isArray(docs) ? docs : []).forEach(function (d) { if (d && d._id && d.time) map[String(d._id).substring(2)] = Number(d.time) || 0; });
                nodes.forEach(function (n) { if (n && n._id && !n.lastconnect && map[n._id]) n.lastconnect = map[n._id]; });
            } catch (e) { }
            next();
        }
        try {
            var db = obj.meshServer.db;
            if (!db || typeof db.GetAllType !== 'function') return go(null);
            var r = db.GetAllType('lastconnect', function (err, docs) { go(err ? null : docs); });
            if (r && typeof r.then === 'function') r.then(go, function () { go(null); });
        } catch (e) { go(null); }
    }

    // ---- IP nội bộ (LAN): MeshCentral lưu thông tin card mạng trong bản ghi 'ifinfo' (_id = 'if' + nodeid) ----
    // Quét tổng quát mọi mảng {address: 'x.x.x.x'} nên không phụ thuộc định dạng netif/netif2. Lỗi thì bỏ qua.
    function lanRank(a) { return /^192\.168\./.test(a) ? 0 : (/^10\./.test(a) ? 1 : (/^172\.(1[6-9]|2\d|3[01])\./.test(a) ? 3 : 2)); }
    function extractLan(doc) {
        var out = [];
        function walk(v, depth) {
            if (!v || depth > 4) return;
            if (Array.isArray(v)) {
                v.forEach(function (e) {
                    if (e && typeof e === 'object' && typeof e.address === 'string') {
                        var a = e.address;
                        if (/^(\d{1,3}\.){3}\d{1,3}$/.test(a) && !/^(127\.|169\.254\.|0\.)/.test(a) && out.indexOf(a) < 0) out.push(a);
                    } else walk(e, depth + 1);
                });
            } else if (typeof v === 'object') {
                Object.keys(v).forEach(function (k) { walk(v[k], depth + 1); });
            }
        }
        walk(doc.netif2 || doc.netif, 0);
        return out.sort(function (x, y) { return lanRank(x) - lanRank(y); }).slice(0, 4);
    }
    function attachNetInfo(nodes, next) {
        var done = false;
        function go(docs) {
            if (done) return; done = true;
            try {
                var map = {};
                (Array.isArray(docs) ? docs : []).forEach(function (d) { if (d && d._id) map[String(d._id).substring(2)] = extractLan(d); });
                nodes.forEach(function (n) { if (n && n._id && map[n._id]) n._lan = map[n._id]; });
            } catch (e) { }
            next();
        }
        try {
            var db = obj.meshServer.db;
            if (!db || typeof db.GetAllType !== 'function') return go(null);
            var r = db.GetAllType('ifinfo', function (err, docs) { go(err ? null : docs); });
            if (r && typeof r.then === 'function') r.then(go, function () { go(null); });
        } catch (e) { go(null); }
    }

    // ---- Đọc thiết bị từ database (cache 15 giây) ----
    var cache = { t: 0, nodes: null };
    function loadNodes(force, cb) {
        var now = Date.now();
        if (!force && cache.nodes && (now - cache.t) < 15000) return cb(null, cache.nodes);
        var db = obj.meshServer.db, done = false;
        function finish(err, docs) {
            if (done) return; done = true;
            if (err) return cb(err);
            if (!Array.isArray(docs)) docs = [];
            attachLastConnect(docs, function () {
                attachNetInfo(docs, function () {
                    cache = { t: Date.now(), nodes: docs };
                    cb(null, docs);
                });
            });
        }
        try {
            if (!db || typeof db.GetAllType !== 'function') return finish(new Error('Không đọc được database của MeshCentral'));
            var r = db.GetAllType('node', finish);
            if (r && typeof r.then === 'function') r.then(function (d) { finish(null, d); }, finish);
        } catch (e) { finish(e); }
    }

    // ---- Trạng thái kết nối ----
    function connBits(nodeid) {
        var ms = obj.meshServer, s = null, c = 0;
        try { if (typeof ms.GetConnectivityState === 'function') s = ms.GetConnectivityState(nodeid); } catch (e) { }
        if (!s && ms.connectivityByNode) s = ms.connectivityByNode[nodeid];
        if (s && typeof s === 'object') c = s.connectivity | 0; else if (typeof s === 'number') c = s | 0;
        try { if (!(c & 1) && ms.webserver && ms.webserver.wsagents && ms.webserver.wsagents[nodeid]) c |= 1; } catch (e) { }
        return c;
    }

    // kind: 'agent' = nhóm có agent (theo dõi online/offline); 'other' = nhóm Local/relay hoặc Intel AMT
    function nodeInfo(n, meshes) {
        var mesh = meshes[n.meshid], mtype = mesh ? mesh.mtype : 2;
        var kind = (mtype === 2 || mtype == null) ? 'agent' : 'other';
        return { kind: kind, online: kind === 'agent' ? ((connBits(n._id) & 1) !== 0) : null };
    }

    // ---- Phân quyền ----
    function isFullAdmin(user) { return !!user && (user.siteadmin === 4294967295 || user.siteadmin === -1); }
    function canSee(user, n) {
        if (isFullAdmin(user)) return true;
        if (n.domain !== user.domain) return false;
        var ws = obj.meshServer.webserver;
        if (ws && typeof ws.GetNodeRights === 'function') {
            try { return ((ws.GetNodeRights(user, n.meshid, n._id) | 0) !== 0); } catch (e) { }
        }
        var l = user.links || {};
        return !!(l[n.meshid] || l[n._id]);
    }

    // ---- Phân loại hệ điều hành ----
    // fam: windows | linux | mac | other (dùng cho thống kê tiến độ chuyển Windows -> Linux)
    function classifyOS(desc) {
        var raw = String(desc || '').trim();
        var d = raw.toLowerCase(), m;
        if (!d) return { name: 'Không rõ', eol: false, fam: 'other' };

        // Windows
        if (d.indexOf('windows') >= 0) {
            if (/server/.test(d)) {
                m = d.match(/(20\d\d)/);
                var y = m ? Number(m[1]) : 0;
                return { name: 'Windows Server' + (m ? ' ' + m[1] : ''), eol: (y > 0 && y <= 2012), fam: 'windows' };
            }
            if (/windows 11/.test(d)) return { name: 'Windows 11', eol: false, fam: 'windows' };
            if (/windows 10/.test(d)) return { name: 'Windows 10', eol: !/ltsc|ltsb|iot/.test(d), fam: 'windows' };
            m = d.match(/windows (xp|vista|7|8\.1|8)/);
            if (m) return { name: 'Windows ' + m[1], eol: true, fam: 'windows' };
            return { name: 'Windows (khác)', eol: false, fam: 'windows' };
        }

        // macOS
        if (/mac|darwin/.test(d)) return { name: 'macOS', eol: false, fam: 'mac' };

        // Zorin OS (vd: "Zorin OS 18.2")
        if (/zorin\s*os|zorinos/.test(d)) {
            m = raw.match(/zorin\s*os\s*([0-9]+(?:\.[0-9]+)?)/i);
            return { name: 'Zorin OS' + (m ? ' ' + m[1] : ''), eol: false, fam: 'linux' };
        }

        // CaramOS (vd: "CaramOS 1.5.4.4 Cinnamon")
        if (/caram\s*os|caramos/.test(d)) {
            m = raw.match(/caram\s*os\s*([0-9]+(?:\.[0-9]+(?:\.[0-9]+)*)?)/i);
            return { name: 'CaramOS' + (m ? ' ' + m[1] : ''), eol: false, fam: 'linux' };
        }

        // Linux Mint (vd: "Linux Mint 22.3")
        if (/linux\s*mint|linuxmint/.test(d)) {
            m = raw.match(/linux\s*mint\s*([0-9]+(?:\.[0-9]+)?)/i) || raw.match(/([0-9]+(?:\.[0-9]+)?)/);
            return { name: 'Linux Mint' + (m ? ' ' + m[1] : ''), eol: false, fam: 'linux', mint: true };
        }

        // Các distro Linux khác có số phiên bản
        var distros = [
            { re: /\bubuntu\b/i, ver: /\bubuntu\s+([0-9]+(?:\.[0-9]+)?)/i, label: 'Ubuntu' },
            { re: /\bdebian\b/i, ver: /\bdebian(?:\s+gnu\/linux)?\s+([0-9]+(?:\.[0-9]+)?)/i, label: 'Debian' },
            { re: /\bfedora\b/i, ver: /\bfedora(?:\s+linux)?\s+([0-9]+)/i, label: 'Fedora' },
            { re: /\brocky(?:\s+linux)?\b/i, ver: /\brocky(?:\s+linux)?\s+([0-9]+(?:\.[0-9]+)?)/i, label: 'Rocky Linux' },
            { re: /\balmalinux\b|\balma\s*linux\b/i, ver: /\balma(?:linux|\s*linux)?\s+([0-9]+(?:\.[0-9]+)?)/i, label: 'AlmaLinux' },
            { re: /\bcentos(?:\s+stream)?\b/i, ver: /\bcentos(?:\s+stream)?\s+([0-9]+(?:\.[0-9]+)?)/i, label: 'CentOS' },
            { re: /\bred\s*hat|\brhel\b/i, ver: /\b(?:red\s*hat(?:\s+enterprise\s+linux)?|rhel)\s+([0-9]+(?:\.[0-9]+)?)/i, label: 'RHEL' },
            { re: /\bopensuse\b|\bsuse\b/i, ver: /\b(?:open)?suse(?:\s+leap|\s+tumbleweed)?\s+([0-9]+(?:\.[0-9]+)?)/i, label: 'openSUSE' },
            { re: /\barch(?:\s*linux)?\b/i, ver: null, label: 'Arch Linux' },
            { re: /\bkali(?:\s*linux)?\b/i, ver: /\bkali(?:\s+linux)?\s+([0-9]+(?:\.[0-9]+)?)/i, label: 'Kali Linux' }
        ];
        for (var i = 0; i < distros.length; i++) {
            if (distros[i].re.test(d)) {
                var vm = distros[i].ver ? raw.match(distros[i].ver) : null;
                return { name: distros[i].label + (vm ? ' ' + vm[1] : ''), eol: false, fam: 'linux' };
            }
        }

        // Các trường hợp Linux còn lại
        if (/linux|ubuntu|debian|centos|red hat|rhel|fedora|rocky|alma|suse|caramos|zorin/.test(d)) {
            return { name: 'Linux', eol: false, fam: 'linux' };
        }

        return { name: 'Khác', eol: false, fam: 'other' };
    }

    function wscState(v) { return v == null ? 'unknown' : (String(v).toUpperCase() === 'OK' ? 'ok' : 'bad'); }

    // ---- Lấy mẫu định kỳ để vẽ biểu đồ và biết máy offline từ khi nào ----
    function sample() {
        try {
            var meshes = (obj.meshServer.webserver && obj.meshServer.webserver.meshes) || {};
            loadNodes(true, function (err, nodes) {
                if (err) return;
                try { // lỗi trong callback bất đồng bộ không được làm sập MeshCentral
                var now = Date.now(), on = 0, tot = 0, seen = {}, offIdx = [];
                var inGrace = (now - startedAt) < getCfg().restartGraceMinutes * 60000; // agent chưa kịp kết nối lại sau khi server khởi động
                nodes.forEach(function (n) {
                    if (!n || !n._id) return;
                    var info = nodeInfo(n, meshes);
                    if (info.kind !== 'agent') return;
                    tot++; if (info.online) on++; else offIdx.push(nodeIdx(n._id, now));
                    nodeIdx(n._id, now);
                    seen[n._id] = 1;
                    var cur = info.online ? 1 : 0, p = state.since[n._id];
                    if (!p) state.since[n._id] = [cur, 0];            // lần đầu thấy: chưa biết thời điểm đổi trạng thái
                    else if (p[0] !== cur) { if (!(inGrace && cur === 0)) state.since[n._id] = [cur, now]; } // trong khoảng ân hạn không coi là máy vừa offline
                });
                Object.keys(state.since).forEach(function (id) { if (!seen[id]) delete state.since[id]; });
                if (tot > 0) state.hist.push([now, on, tot, offIdx]);
                var cutoff = now - getCfg().keepDays * 86400000;
                while (state.hist.length && state.hist[0][0] < cutoff) state.hist.shift();
                saveState();
                } catch (e) { }
            });
        } catch (e) { }
    }

    var samplerStarted = false;
    function startSampler() {
        if (samplerStarted) return; samplerStarted = true;
        // Ghi lại lúc MeshCentral khởi động để biểu đồ đánh dấu và loại các mẫu tụt giả
        try {
            var keep = Date.now() - getCfg().keepDays * 86400000;
            state.starts = state.starts.filter(function (t) { return t >= keep; });
            state.starts.push(startedAt);
            saveState();
        } catch (e) { }
        // Chờ 2 phút sau khi server khởi động để agent kịp kết nối lại, tránh ghi mẫu "tụt" giả
        var first = setTimeout(function () {
            sample();
            var iv = setInterval(sample, getCfg().sampleMinutes * 60000);
            if (iv.unref) iv.unref();
        }, 120000);
        if (first.unref) first.unref();
    }
    obj.server_startup = function () { startSampler(); startCollector(); };
    startSampler();
    startCollector();

    // Biểu đồ cho người dùng thường: chỉ đếm các máy họ được xem. Mẫu cũ (chưa có danh sách máy offline) không dùng được nên bỏ qua.
    function userHistory(vis) {
        var vi = Object.keys(vis).map(Number), out = [];
        if (!vi.length) return out;
        state.hist.forEach(function (p) {
            if (!Array.isArray(p[3])) return;
            var off = {}, tot = 0, offN = 0;
            p[3].forEach(function (i) { off[i] = 1; });
            vi.forEach(function (i) { if (state.first[i] <= p[0]) { tot++; if (off[i]) offN++; } });
            if (tot > 0) out.push([p[0], tot - offN, tot]);
        });
        return out;
    }

    // ---- Defender: từ v1.0.46 lấy từ bản ghi node (MeshCentral tự cập nhật: n.defender, n.av) nên agent không phải chạy Get-MpComputerStatus nữa ----
    // Trả về { dr: bảo vệ thời gian thực, da: tuổi mẫu virus (ngày), dm: 'Normal' | 'Passive' } hoặc null khi bản ghi không có dữ liệu Defender
    function defenderFromRecord(n) {
        try {
            var df = n && n.defender;
            if (!df || typeof df !== 'object') return null;
            var o = {}, m, i, other = false, av = Array.isArray(n.av) ? n.av : [];
            if (typeof df.RealTimeProtection === 'boolean') o.dr = df.RealTimeProtection;
            m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(?:\.\d+)?(?:([+-])(\d{3}))?/.exec(String(df.AntivirusSignatureLastUpdated || ''));   // định dạng WMI: yyyymmddHHMMSS.ffffff+UUU (UUU = phút lệch UTC)
            if (m) {
                var off = m[7] ? (m[7] === '-' ? -1 : 1) * Number(m[8]) : 0;
                var days = Math.floor((Date.now() - (Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) - off * 60000)) / 86400000);
                if (days >= 0 && days <= 36500) o.da = days;
            }
            if (o.dr === undefined && o.da === undefined) return null;
            for (i = 0; i < av.length; i++) { if (av[i] && av[i].enabled && !/defender/i.test(String(av[i].product || ''))) other = true; }
            o.dm = other ? 'Passive' : 'Normal';   // có phần mềm diệt virus khác đang bật thì Defender chỉ là phụ
            return o;
        } catch (e) { return null; }
    }
    function withDefender(m, n, os, cfg) {
        if (!m || cfg.collectMode !== 'groups' || !os || os.fam !== 'windows') return m;
        var dd = defenderFromRecord(n);
        if (!dd) return m;
        var o = {}, k;
        Object.keys(m).forEach(function (kk) { o[kk] = m[kk]; });
        o.s = {}; if (m.s) Object.keys(m.s).forEach(function (kk) { o.s[kk] = m.s[kk]; });
        for (k in dd) if (Object.prototype.hasOwnProperty.call(dd, k)) o.s[k] = dd[k];
        return o;
    }

    // ---- Dựng dữ liệu trả về cho từng người dùng ----
    function build(user, nodes) {
        var meshes = (obj.meshServer.webserver && obj.meshServer.webserver.meshes) || {};
        var cfg = getCfg(), now = Date.now(), full = isFullAdmin(user);
        var groups = [], gIndex = {}, devices = [], visIdx = {}, visN = 0;
        nodes.forEach(function (n) {
            if (!n || !n._id || !canSee(user, n)) return;
            var info = nodeInfo(n, meshes);
            if (info.kind === 'agent' && idIndex[n._id] !== undefined) { visIdx[idIndex[n._id]] = 1; visN++; }
            if (!(n.meshid in gIndex)) {
                gIndex[n.meshid] = groups.length;
                groups.push({ name: (meshes[n.meshid] && meshes[n.meshid].name) || '(không rõ nhóm)', kind: info.kind });
            }
            var os = classifyOS(n.osdesc), st = state.since[n._id], sec = null;
            if (n.wsc && typeof n.wsc === 'object') sec = { av: wscState(n.wsc.antiVirus), fw: wscState(n.wsc.firewall), up: wscState(n.wsc.autoUpdate) };
            var agv = Number(n.agent && n.agent.ver); // 0 hoặc thiếu = chưa lấy được phiên bản thực tế
            // Phiên bản thật nằm ở agent.core, dạng "Feb 15 2026, 2280829706" (ngày build, mã build theo nền tảng)
            var agc = (n.agent && n.agent.core) ? String(n.agent.core) : '', cm = agc.match(/^([A-Za-z]{3,9})\s+(\d{1,2})\s+(\d{4})/);
            var agd = cm ? Date.parse(cm[1] + ' ' + cm[2] + ', ' + cm[3] + ' 00:00:00 UTC') : NaN;
            devices.push({
                id: String(n._id).split('/').pop(),
                name: n.name || n.host || '(không tên)',
                g: gIndex[n.meshid],
                kind: info.kind,
                on: info.online,
                os: os.name, osdesc: n.osdesc || '', eol: os.eol, fam: os.fam,
                // IP public chỉ gửi cho admin toàn quyền; người dùng thường không nhận được dữ liệu này
                ip: full ? (n.ip || (n.lastaddr ? String(n.lastaddr).replace(/:\d+$/, '') : '')) : '',
                last: n.lastconnect || 0,
                since: (st && st[0] === 0 && st[1] > 0) ? st[1] : 0,
                ag: (isFinite(agv) && agv > 0) ? agv : null,
                agd: isFinite(agd) ? agd : 0, agc: agc,
                lan: n._lan || [],
                mx: withDefender(mx[n._id] || null, n, os, cfg),
                ak: ask[n._id] || null,       // lần cuối server gửi yêu cầu từng nhóm cho máy này {f,w,s}
                mxe: mxErr[n._id] || null,   // lỗi đọc từng nhóm lần gần nhất (chẩn đoán)
                core: (n.agent && n.agent.core) ? String(n.agent.core).slice(0, 40) : '',   // bản core agent đang chạy
                desc: n.desc ? String(n.desc) : '',
                aid: (n.agent && n.agent.id != null) ? n.agent.id : null, // loại agent theo nền tảng/kiến trúc
                sec: sec,
                tags: Array.isArray(n.tags) ? n.tags.map(function (t) { return String(t); }).filter(Boolean) : []
            });
        });
        devices.sort(function (a, b) { return a.name.toLowerCase() < b.name.toLowerCase() ? -1 : 1; });
        return {
            generatedAt: now, offlineDays: cfg.offlineDays, sampleMinutes: cfg.sampleMinutes, metricsMinutes: cfg.metricsMinutes, slowAt: cfg.slowAt, staticAt: cfg.staticAt, utcOffsetMinutes: cfg.utcOffsetMinutes,
            isAdmin: full, groups: groups, devices: devices,
            history: full ? state.hist.map(function (p) { return [p[0], p[1], p[2]]; }) : userHistory(visIdx),
            starts: state.starts,
            policy: {
                utc: cfg.utcOffsetMinutes, start: cfg.work[0], end: cfg.work[1], days: cfg.workDays,
                alwaysMin: cfg.alwaysOnMinutes, officeMin: cfg.officeOfflineMinutes, endGraceMin: cfg.endGraceMinutes,
                restartGraceMin: cfg.restartGraceMinutes, alwaysTags: cfg.alwaysOnTags
            }
        };
    }

    // Đọc lại dashboard.html khi file đổi (so sánh thời điểm sửa), nên thay file không cần restart MeshCentral
    var page = null, pageMtime = 0;
    function getPage() {
        var f = path.join(__dirname, 'dashboard.html');
        try { var m = fs.statSync(f).mtimeMs; if (page == null || m !== pageMtime) { page = fs.readFileSync(f, 'utf8'); pageMtime = m; } }
        catch (e) { if (page == null) throw e; }
        return page;
    }

    // ---- HTTP: do MeshCentral gọi sau khi đã kiểm tra đăng nhập ----
    obj.handleAdminReq = function (req, res, user) {
        try {
            res.set('Cache-Control', 'no-store');
            if (String(req.query.data) === '1') {
                // force=1 (nút Làm mới): bỏ cache 15 giây; chặn lặp quá dày (tối thiểu 3 giây giữa hai lần đọc database)
                var force = String(req.query.force) === '1' && (Date.now() - cache.t) > 3000;
                loadNodes(force, function (err, nodes) {
                    if (err) return res.status(500).json({ error: String(err.message || err) });
                    try { res.json(build(user, nodes)); } catch (e) { res.status(500).json({ error: String(e.message || e) }); }
                });
                return;
            }
            // Chẩn đoán (chỉ admin toàn quyền): /pluginadmin.ashx?pin=itdashboard&debug=1
            // Cho xem dữ liệu agent/wsc thô của từng máy để biết MeshCentral thực sự cung cấp những gì.
            if (String(req.query.debug) === '1') {
                if (!isFullAdmin(user)) return res.sendStatus(403);
                return loadNodes(false, function (err, nodes) {
                    if (err) return res.status(500).json({ error: String(err.message || err) });
                    var wsa = (obj.meshServer.webserver && obj.meshServer.webserver.wsagents) || {};
                    var dbg = nodes.filter(function (n) { return n && n._id; }).map(function (n) {
                        // Toàn bộ bản ghi thiết bị (trừ vài trường lớn) + các trường dạng đơn giản của kết nối agent đang online
                        var rec = {};
                        Object.keys(n).forEach(function (k) { if (k !== 'wsc' && k !== 'intelamt') { try { rec[k] = n[k]; } catch (e) { } } });
                        var live = null;
                        try {
                            var w = wsa[n._id];
                            if (w) {
                                live = { agentInfo: w.agentInfo || null, props: {} };
                                Object.keys(w).forEach(function (k) {
                                    var v = w[k], t = typeof v;
                                    if (v == null || t === 'function') return;
                                    if (t === 'string' || t === 'number' || t === 'boolean') live.props[k] = v;
                                    else if (Array.isArray(v) && v.length < 20 && v.every(function (e) { return typeof e !== 'object'; })) live.props[k] = v;
                                });
                            }
                        } catch (e) { }
                        return { name: n.name, lan: n._lan || null, metrics: mx[n._id] || null, err: mxErr[n._id] || null, miss: miss[n._id] || null, resets: resets[n._id] || null, asked: ask[n._id] || null, record: rec, live: live };
                    });
                    res.json({ metricsMinutes: getCfg().metricsMinutes, collectMode: getCfg().collectMode, requestsSent: mxStat.sent, reportsReceived: mxStat.received, reportErrors: mxStat.errors, lastReportAt: mxStat.lastReceived || null, devices: dbg });
                });
            }
            res.type('html').send(getPage());
        } catch (e) {
            res.status(500).send('Lỗi plugin IT Dashboard: ' + String(e.message || e));
        }
    };
    obj.handleAdminPostReq = function (req, res, user) { res.sendStatus(404); };

    return obj;
};
