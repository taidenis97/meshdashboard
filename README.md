# IT Dashboard cho MeshCentral

Trang bảng điều khiển cho IT: số máy online/offline theo từng nhóm (mỗi ô vuông là một máy),
máy offline lâu, bảo mật Windows (theo Windows Security Center), hệ điều hành hết hỗ trợ,
biểu đồ số máy online 24 giờ / 7 ngày và bảng thiết bị có tìm kiếm, lọc, sắp xếp.

## Cài đặt

1. Đảm bảo `config.json` của MeshCentral có (chú ý **plugins** và **enabled**):
   ```json
   "settings": { "plugins": { "enabled": true } }
   ```
2. Đưa thư mục này lên một repo GitHub của bạn, rồi sửa 5 chỗ `YOUR_GITHUB_USER` trong `config.json`.
3. Restart MeshCentral, đăng nhập admin toàn quyền, vào **My Server → Plugins → Download plugin**,
   dán URL: `https://raw.githubusercontent.com/<user>/MeshCentral-ITDashboard/main/config.json`
4. Bật plugin, mở trang: `https://<tên-miền>/pluginadmin.ashx?pin=itdashboard&user=1`
   (cũng có nút nổi "DASHBOARD" (vị trí mặc định chỉnh bằng `DEF_X`, `DEF_Y` trong `itdashboard.js`)).
   Nút này **kéo thả được đến vị trí tùy ý** (vị trí được nhớ theo trình duyệt); bấm đúp để đưa về góc phải dưới; Alt + phím mũi tên (giữ thêm Shift để dịch xa hơn) để di chuyển bằng bàn phím.

## Trạng thái hiển thị
- **Bảo mật** tách 3 trạng thái: *Đạt kiểm tra cơ bản* (Antivirus, Tường lửa, Cập nhật đều OK qua Windows Security Center; chưa gồm bản vá, EDR, BitLocker), *Cảnh báo* (có vấn đề), *Chưa kiểm tra* (chưa thu thập được dữ liệu, không coi là bình thường). Linux/macOS hiển thị *Không áp dụng*.
- **Agent**: phiên bản 0/trống hiển thị *Chưa xác định*; bản thấp hơn bản cao nhất trong hệ thống được đánh dấu *cũ*.
- **Offline**: hiển thị *Offline 15 phút / 3 giờ / 2 ngày* hoặc *Chưa xác định lần kết nối cuối*.
- **Hệ điều hành**: một thanh tỷ lệ Linux / Windows (Windows / Linux / số máy Linux offline) và bảng số máy theo từng phiên bản hệ điều hành.

- **IP:** cột IP chỉ hiện IP nội bộ. **IP public chỉ admin toàn quyền xem được** (rê chuột vào ô; máy không có IP nội bộ thì admin thấy IP public rút gọn màu nhạt). Với người dùng thường, server không gửi IP public về trình duyệt. Ghi chú (Description) của thiết bị hiện ngay dưới tên máy.

## CPU, RAM, ổ đĩa, uptime
Plugin có module chạy trên agent (`modules_meshcore/itdashboard.js`). MeshCentral tự nạp module này vào agent khi khởi động, nên **sau khi cập nhật plugin phải restart MeshCentral**; agent nhận module khi kết nối lại.
- Mỗi `metricsMinutes` phút (mặc định 10), server yêu cầu agent gửi: % CPU, RAM tổng/đang dùng, dung lượng các ổ đĩa, uptime. Windows đọc qua PowerShell (CIM), Linux đọc `/proc` và `df`. macOS chưa hỗ trợ.
- Chỉ đọc số liệu tổng quát; không đọc tiến trình, tệp hay dữ liệu người dùng.
- Số liệu lưu ở `itdashboard-metrics.json` trong thư mục dữ liệu của MeshCentral (giữ tối đa 30 ngày).
- Module cũng đọc: Windows Defender (bảo vệ thời gian thực, tuổi mẫu virus, chế độ chạy), BitLocker ổ C: (không có trên Windows Home) và trạng thái chờ khởi động lại (Windows; Linux Debian/Ubuntu/Mint).
- Nhóm **Sức khỏe máy** cảnh báo khi: ổ đĩa còn dưới 15% hoặc dưới 10 GB; RAM dùng từ 90%; chờ khởi động lại; chạy liên tục từ 30 ngày; Defender (khi là phần mềm diệt virus chính) tắt bảo vệ thời gian thực hoặc mẫu virus cũ từ 7 ngày. Chỉ xét máy đang online có số liệu mới.
- BitLocker chỉ hiển thị và lọc (không tính là cảnh báo) vì nhiều đơn vị không bắt buộc mã hóa ổ đĩa.
- Chưa kiểm tra: bản vá cụ thể (KB), EDR của bên thứ ba, phần mềm cài đặt.
- Chẩn đoán: `/pluginadmin.ashx?pin=itdashboard&debug=1` (admin toàn quyền) có `requestsSent` / `reportsReceived`. Nếu `requestsSent` tăng mà `reportsReceived` luôn bằng 0 thì agent chưa nạp module hoặc chạy lỗi.
- Tắt tính năng: đặt `"metricsMinutes": 0`.

## Card màn hình (GPU)
Module trên agent đọc tên card màn hình và VRAM: Windows lấy tên từ `Win32_VideoController` và VRAM 64 bit từ registry của driver (WMI `AdapterRAM` chỉ tối đa 4 GB nên chỉ dùng làm dự phòng); Linux lấy tên từ `lspci`, VRAM từ `nvidia-smi` (NVIDIA) hoặc sysfs (AMD, khi máy chỉ có một card AMD). Card Intel dùng bộ nhớ chia sẻ nên VRAM chỉ mang tính tham khảo. Cột "Card màn hình" tìm kiếm và sắp xếp được. Dữ liệu đi từ agent về server (`itdashboard.js`, trường `g`) rồi mới tới giao diện, nên cần cập nhật **cả** server lẫn `modules_meshcore/itdashboard.js` và restart MeshCentral.

## Màn hình kết nối
Module agent đọc danh sách màn hình đang cắm vào máy: hãng, model, số serial, năm sản xuất, kích thước chéo (inch) và loại cổng (HDMI, DisplayPort, DVI, VGA, Nội bộ). Windows đọc từ WMI `root\wmi` (`WmiMonitorID`, `WmiMonitorBasicDisplayParams`, `WmiMonitorConnectionParams`); Linux giải mã EDID trong `/sys/class/drm/card*-*/edid` (chỉ cổng đang cắm màn hình). Máy ảo, máy chưa cắm màn hình hoặc màn hình không có EDID sẽ hiện "—". Cột "Màn hình" tìm kiếm (theo hãng, model, serial) và sắp xếp (theo số màn hình) được; số serial và năm sản xuất xem khi rê chuột; CSV có thêm hai cột "Số màn hình" và "Màn hình". Dữ liệu đi theo trường `mo` từ agent về server, nên cần cập nhật **cả** server, `modules_meshcore/itdashboard.js` và `dashboard.html`, rồi restart MeshCentral.

## Bảng danh sách thiết bị
Chọn số dòng mỗi trang (10, 20, 50, 100 hoặc Tất cả) ở dưới bảng; lựa chọn được nhớ theo trình duyệt. Khi in PDF luôn in tất cả các dòng đang lọc.
Bảng luôn vừa chiều ngang, không có thanh cuộn ngang. Màn hình hẹp (dưới 1280 / 1160 / 1060 / 820 px) tự ẩn bớt cột phụ (Uptime, rồi Card màn hình và Màn hình, rồi Hệ điều hành và CPU, rồi Nhóm, IP và Ổ hệ thống). Khi in PDF các cột đều hiện đủ; hàng KPI luôn in ở dạng đầy đủ (không in dạng thu gọn) và bảng thiết bị nối tiếp ngay sau khối trước (không ép sang trang mới, tránh trang trống).

- **STT**: số thứ tự theo thứ tự đang hiển thị (tiếp nối giữa các trang), không sắp xếp theo cột này.
- **CPU**: tên bộ vi xử lý kèm số nhân / số luồng (cột "Tải CPU" bên cạnh là % đang dùng). Tên CPU do module agent đọc (Windows: `Win32_Processor`; Linux: `/proc/cpuinfo` và `nproc`) nên máy nào chưa nạp module mới sẽ hiện "—" cho đến chu kỳ thu thập kế tiếp sau khi cập nhật plugin, restart MeshCentral và agent kết nối lại. Ô tìm kiếm cũng tìm theo tên CPU.
- Cột **Thời gian** đã bỏ; thời lượng offline hiện ngay dưới trạng thái của máy (rê chuột vào để xem "Offline từ ...").
- Thứ tự cột: STT, Trạng thái, Tên máy, Nhóm, Hệ điều hành, CPU, Card màn hình, Màn hình, IP, Tải CPU, RAM, Ổ hệ thống, Uptime, Bảo mật. Hàng tiêu đề căn giữa, có nền màu; bấm vào tiêu đề để sắp xếp.
- Hàng thống kê (KPI) ở đầu trang được ghim lại khi cuộn trang và tự thu gọn. Đã bỏ khung "Bản dựng agent" (bộ lọc "Agent cũ / chưa rõ" vẫn còn).
- Hàng xen kẽ màu (có cả giao diện tối), cột Bảo mật rộng hơn và mỗi mục Defender / BitLocker không bị ngắt giữa chừng. Hàng thống kê ở đầu trang tô màu theo loại số liệu; ô cảnh báo bằng 0 chuyển xám để ô có vấn đề nổi bật.

## Export danh sách thiết bị
Nút **Export** ở đầu bảng "Danh sách thiết bị" xuất đúng danh sách đang lọc và sắp xếp (tất cả các dòng, không chỉ trang đang xem):
- **Xuất PDF**: mở hộp thoại in của trình duyệt chỉ với bảng thiết bị, kèm giờ xuất, số thiết bị và bộ lọc đang dùng. Chọn "Lưu dạng PDF" làm máy in.
- **Xuất Excel / CSV**: tải tệp `danh-sach-thiet-bi-<ngày-giờ>.csv` (UTF-8, mở được bằng Excel). Cột IP public chỉ có khi đăng nhập admin toàn quyền.

## Trạng thái offline
(Đã bỏ phần cảnh báo "mất kết nối bất thường" và thẻ KPI tương ứng từ 1.0.27.)
- Mọi máy offline đều hiện rõ "Offline từ <giờ> hôm nay/hôm qua/ngày" kèm thời lượng.
- Ngay sau khi MeshCentral khởi động lại (`restartGraceMinutes`, mặc định 15 phút) plugin không coi máy chưa kịp kết nối lại là offline. Các mẫu rơi vào khoảng đó bị bỏ khỏi biểu đồ và mục "Thấp nhất" (không vẽ nhãn hay vạch đánh dấu); mục "Thấp nhất" chỉ tính trong giờ làm việc. Mốc khởi động chỉ được ghi từ phiên bản 1.0.18 trở đi.
- Khối "Cần xử lý" có chiều cao cố định bằng khung biểu đồ, danh sách dài thì cuộn bên trong; mặc định mở tab **Tất cả**: mọi vấn đề gộp theo từng máy, xếp theo mức độ (Nghiêm trọng, Cần xử lý, Lưu ý).

## In / lưu PDF làm báo cáo
Dùng chức năng in của trình duyệt (Ctrl+P, chọn "Lưu dạng PDF"). Trang đã có CSS riêng: giữ nguyên màu (không cần bật "Background graphics"), ẩn ô lọc và các nút, khổ A4 ngang, bảng thiết bị tự lặp tiêu đề cột ở mỗi trang.

## Cấu hình tùy chọn

```json
"settings": { "plugins": { "enabled": true,
  "itdashboard": { "offlineDays": 7, "sampleMinutes": 5, "keepDays": 7, "metricsMinutes": 10 } } }
```
- `offlineDays`: ngưỡng coi là "offline lâu" (mặc định 7)
- `sampleMinutes`: chu kỳ ghi mẫu cho biểu đồ (mặc định 5)
- `keepDays`: số ngày giữ lịch sử (mặc định 7)
- `workHours` (mặc định `"08:00-17:00"`), `workDays` (0 = Chủ nhật ... 6 = Thứ bảy; mặc định `[1,2,3,4,5,6]`, tức thứ Hai đến thứ Bảy), `utcOffsetMinutes` (mặc định 420 = UTC+7): giờ làm việc dùng cho biểu đồ (vùng xám và mục "Thấp nhất")
- `restartGraceMinutes` (15). Các tùy chọn `alwaysOnMinutes`, `officeOfflineMinutes`, `endGraceMinutes`, `alwaysOnTags` không còn tác dụng.
- `metricsMinutes`: chu kỳ (phút) lấy CPU/RAM/ổ đĩa/uptime từ agent (mặc định 10, đặt 0 để tắt)

Lịch sử lưu ở `meshcentral-data/itdashboard-state.json`. Nhớ backup cùng `meshcentral-data`.

## Biểu đồ số máy online
Có 3 kiểu, đổi bằng nút cạnh nút 24 giờ / 7 ngày: **Cột** (mặc định, trung bình mỗi giờ với 24 giờ, mỗi 6 giờ với 7 ngày; rê chuột xem thấp nhất / cao nhất), **Đường %** (tỷ lệ máy online) và **Bậc thang** (kiểu cũ). Trong "Thống kê thiết bị", số liệu online/tổng hiện ngay sau tên nhóm.

## Phân quyền
- Đăng nhập do MeshCentral xử lý, chưa đăng nhập thì không xem được.
- Người dùng thường chỉ thấy thiết bị trong nhóm họ có quyền.
- Biểu đồ "Số máy online theo thời gian": admin toàn quyền thấy toàn hệ thống; người dùng thường thấy biểu đồ chỉ tính các thiết bị họ được xem. Từ 1.0.28 plugin mới ghi thêm danh sách máy offline ở mỗi mẫu, nên với người dùng thường biểu đồ đầy dần từ lúc cập nhật (các mẫu cũ không dùng được).

## Tắt nút nổi
Trong `itdashboard.js` đổi `obj.exports = ['onWebUIStartupEnd'];` thành `obj.exports = [];`.

## Giới hạn
- Chỉ đếm online/offline cho nhóm thiết bị loại Agent. Nhóm Local (relay) và Intel AMT hiện là "Không có agent".
- Chạy đúng cho một server MeshCentral (chưa tính peer server).
- Plugin không được nhóm MeshCentral hỗ trợ chính thức. Khi gặp lỗi lạ, tắt plugin trước.
