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
   (cũng có nút nổi "Bảng điều khiển IT" ở góc dưới bên phải giao diện MeshCentral).
   Nút này **kéo thả được đến vị trí tùy ý** (vị trí được nhớ theo trình duyệt); bấm đúp để đưa về góc phải dưới; Alt + phím mũi tên (giữ thêm Shift để dịch xa hơn) để di chuyển bằng bàn phím.

## Trạng thái hiển thị
- **Bảo mật** tách 3 trạng thái: *Đạt kiểm tra cơ bản* (Antivirus, Tường lửa, Cập nhật đều OK qua Windows Security Center; chưa gồm bản vá, EDR, BitLocker), *Cảnh báo* (có vấn đề), *Chưa kiểm tra* (chưa thu thập được dữ liệu, không coi là bình thường). Linux/macOS hiển thị *Không áp dụng*.
- **Agent**: phiên bản 0/trống hiển thị *Chưa xác định*; bản thấp hơn bản cao nhất trong hệ thống được đánh dấu *cũ*.
- **Offline**: hiển thị *Offline 15 phút / 3 giờ / 2 ngày* hoặc *Chưa xác định lần kết nối cuối*.
- **Hệ điều hành**: một thanh tỷ lệ Linux / Windows (Windows / Linux / số máy Linux offline) và bảng số máy theo từng phiên bản hệ điều hành.

- **IP:** cột IP hiện IP nội bộ (nếu MeshCentral có) kèm IP public rút gọn. Ghi chú (Description) của thiết bị hiện ngay dưới tên máy.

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

## Cấu hình tùy chọn

```json
"settings": { "plugins": { "enabled": true,
  "itdashboard": { "offlineDays": 7, "sampleMinutes": 5, "keepDays": 7, "metricsMinutes": 10 } } }
```
- `offlineDays`: ngưỡng coi là "offline lâu" (mặc định 7)
- `sampleMinutes`: chu kỳ ghi mẫu cho biểu đồ (mặc định 5)
- `keepDays`: số ngày giữ lịch sử (mặc định 7)
- `metricsMinutes`: chu kỳ (phút) lấy CPU/RAM/ổ đĩa/uptime từ agent (mặc định 10, đặt 0 để tắt)

Lịch sử lưu ở `meshcentral-data/itdashboard-state.json`. Nhớ backup cùng `meshcentral-data`.

## Phân quyền
- Đăng nhập do MeshCentral xử lý, chưa đăng nhập thì không xem được.
- Người dùng thường chỉ thấy thiết bị trong nhóm họ có quyền.
- Biểu đồ lịch sử (toàn hệ thống) chỉ hiện cho admin toàn quyền.

## Tắt nút nổi
Trong `itdashboard.js` đổi `obj.exports = ['onWebUIStartupEnd'];` thành `obj.exports = [];`.

## Giới hạn
- Chỉ đếm online/offline cho nhóm thiết bị loại Agent. Nhóm Local (relay) và Intel AMT hiện là "Không có agent".
- Chạy đúng cho một server MeshCentral (chưa tính peer server).
- Plugin không được nhóm MeshCentral hỗ trợ chính thức. Khi gặp lỗi lạ, tắt plugin trước.
