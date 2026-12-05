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
 *       "itdashboard": { "offlineDays": 7, "sampleMinutes": 5, "keepDays": 7 } } }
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
            if (document.getElementById('itdashboardLink')) return;
            var KEY = 'itdashboardPos';
            var a = document.createElement('a');
            a.id = 'itdashboardLink';
            a.href = 'pluginadmin.ashx?pin=itdashboard&user=1';
            a.target = '_blank';
            a.rel = 'noopener';
            a.title = 'Bấm để mở. Giữ chuột và kéo để đổi vị trí. Bấm đúp để đưa về góc dưới bên phải.';
            a.textContent = 'Bảng điều khiển IT';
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
                a.style.right = '16px'; a.style.bottom = '16px';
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
                a.style.left = 'auto'; a.style.top = 'auto';
                a.style.right = '16px'; a.style.bottom = '16px';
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
            keepDays: num(c.keepDays != null ? c.keepDays : c.keepdays, 7, 1, 30)
        };
    }

    // ---- Trạng thái lưu file: lịch sử số máy online + thời điểm đổi trạng thái ----
    var state = { v: 1, hist: [], since: {} };
    var statePath = path.join(obj.meshServer.datapath || __dirname, 'itdashboard-state.json');
    try {
        var raw = JSON.parse(fs.readFileSync(statePath, 'utf8'));
        if (raw && Array.isArray(raw.hist)) state.hist = raw.hist;
        if (raw && raw.since && typeof raw.since === 'object') state.since = raw.since;
    } catch (e) { /* lần chạy đầu chưa có file */ }

    function saveState() {
        try {
            var tmp = statePath + '.tmp';
            fs.writeFileSync(tmp, JSON.stringify(state));
            fs.renameSync(tmp, statePath);
        } catch (e) { /* không ghi được thì bỏ qua, dashboard vẫn chạy */ }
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
    // fam: windows | linux | mac | other (dùng cho thống kê tiến độ chuyển Windows -> Linux Mint)
    function classifyOS(desc) {
        var d = String(desc || '').toLowerCase(), m;
        if (!d) return { name: 'Không rõ', eol: false, fam: 'other' };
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
        if (/mac|darwin/.test(d)) return { name: 'macOS', eol: false, fam: 'mac' };
        if (/linux mint|linuxmint/.test(d)) {
            m = d.match(/(\d+(?:\.\d+)?)/);
            return { name: 'Linux Mint' + (m ? ' ' + m[1] : ''), eol: false, fam: 'linux', mint: true };
        }
        if (/linux|ubuntu|debian|centos|red hat|rhel|fedora|rocky|alma|suse/.test(d)) return { name: 'Linux', eol: false, fam: 'linux' };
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
                var now = Date.now(), on = 0, tot = 0, seen = {};
                nodes.forEach(function (n) {
                    if (!n || !n._id) return;
                    var info = nodeInfo(n, meshes);
                    if (info.kind !== 'agent') return;
                    tot++; if (info.online) on++;
                    seen[n._id] = 1;
                    var cur = info.online ? 1 : 0, p = state.since[n._id];
                    if (!p) state.since[n._id] = [cur, 0];            // lần đầu thấy: chưa biết thời điểm đổi trạng thái
                    else if (p[0] !== cur) state.since[n._id] = [cur, now];
                });
                Object.keys(state.since).forEach(function (id) { if (!seen[id]) delete state.since[id]; });
                if (tot > 0) state.hist.push([now, on, tot]);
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
        // Chờ 2 phút sau khi server khởi động để agent kịp kết nối lại, tránh ghi mẫu "tụt" giả
        var first = setTimeout(function () {
            sample();
            var iv = setInterval(sample, getCfg().sampleMinutes * 60000);
            if (iv.unref) iv.unref();
        }, 120000);
        if (first.unref) first.unref();
    }
    obj.server_startup = function () { startSampler(); };
    startSampler();

    // ---- Dựng dữ liệu trả về cho từng người dùng ----
    function build(user, nodes) {
        var meshes = (obj.meshServer.webserver && obj.meshServer.webserver.meshes) || {};
        var cfg = getCfg(), now = Date.now(), full = isFullAdmin(user);
        var groups = [], gIndex = {}, devices = [];
        nodes.forEach(function (n) {
            if (!n || !n._id || !canSee(user, n)) return;
            var info = nodeInfo(n, meshes);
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
                ip: n.ip || (n.lastaddr ? String(n.lastaddr).replace(/:\d+$/, '') : ''),
                last: n.lastconnect || 0,
                since: (st && st[0] === 0 && st[1] > 0) ? st[1] : 0,
                ag: (isFinite(agv) && agv > 0) ? agv : null,
                agd: isFinite(agd) ? agd : 0, agc: agc,
                lan: n._lan || [],
                users: usersOf(n),
                desc: n.desc ? String(n.desc) : '',
                aid: (n.agent && n.agent.id != null) ? n.agent.id : null, // loại agent theo nền tảng/kiến trúc
                sec: sec,
                tags: Array.isArray(n.tags) ? n.tags.map(function (t) { return String(t); }).filter(Boolean) : []
            });
        });
        devices.sort(function (a, b) { return a.name.toLowerCase() < b.name.toLowerCase() ? -1 : 1; });
        return {
            generatedAt: now, offlineDays: cfg.offlineDays, sampleMinutes: cfg.sampleMinutes,
            isAdmin: full, groups: groups, devices: devices,
            history: full ? state.hist : null
        };
    }

    // Người dùng đang đăng nhập trên máy (MeshCentral lưu ở lusers hoặc users tùy phiên bản)
    function usersOf(n) {
        var u = n.lusers != null ? n.lusers : n.users;
        if (u == null || u === '') return [];
        if (!Array.isArray(u)) u = [u];
        return u.map(function (x) { return String(x); }).filter(Boolean).slice(0, 5);
    }

    var page = null;
    function getPage() {
        if (page == null) page = fs.readFileSync(path.join(__dirname, 'dashboard.html'), 'utf8');
        return page;
    }

    // ---- HTTP: do MeshCentral gọi sau khi đã kiểm tra đăng nhập ----
    obj.handleAdminReq = function (req, res, user) {
        try {
            res.set('Cache-Control', 'no-store');
            if (String(req.query.data) === '1') {
                loadNodes(false, function (err, nodes) {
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
                    res.json(nodes.filter(function (n) { return n && n._id; }).map(function (n) {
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
                        return { name: n.name, lan: n._lan || null, record: rec, live: live };
                    }));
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
