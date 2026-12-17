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
- **Bảo mật** tách 3 trạng thái: *Đạt kiểm tra cơ bản* (Antivirus, Tường lửa, Cập nhật đều OK qua Windows Security Center; chưa gồm bản vá, EDR, BitLocker), *Cảnh báo* (có vấn đề), *Chưa kiểm tra* (chưa thu thập được dữ liệu, không coi là bình thường). macOS hiển thị *Không áp dụng*. Linux không có Windows Security Center nên không có 3 trạng thái trên; thay vào đó cột Bảo mật hiện tình trạng **tường lửa** (xem mục *Tường lửa Linux*).
- **Agent**: phiên bản 0/trống hiển thị *Chưa xác định*; bản thấp hơn bản cao nhất trong hệ thống được đánh dấu *cũ*.
- **Offline**: hiển thị *Offline 15 phút / 3 giờ / 2 ngày* hoặc *Chưa xác định lần kết nối cuối*.
- **Hệ điều hành**: một thanh tỷ lệ Linux / Windows (Windows / Linux / số máy Linux offline) và bảng số máy theo từng phiên bản hệ điều hành.

- **IP:** cột IP chỉ hiện IP nội bộ. **IP public chỉ admin toàn quyền xem được** (rê chuột vào ô; máy không có IP nội bộ thì admin thấy IP public rút gọn màu nhạt). Với người dùng thường, server không gửi IP public về trình duyệt. Ghi chú (Description) của thiết bị hiện ngay dưới tên máy.

## CPU, RAM, ổ đĩa, uptime
Plugin có module chạy trên agent (`modules_meshcore/itdashboard.js`). MeshCentral tự nạp module này vào agent khi khởi động, nên **sau khi cập nhật plugin phải restart MeshCentral**; agent nhận module khi kết nối lại.
- **Chế độ thu thập** (`collectMode`): mặc định từ v1.0.46 là `"groups"`: chia số liệu thành 3 nhóm, mỗi nhóm một lịch và một tiến trình riêng để mỗi 10 phút máy chỉ đọc phần nhẹ. Đặt `"collectMode": "single"` để quay lại cách của v1.0.37: mỗi `metricsMinutes` phút (và 15 giây sau khi máy kết nối) server xin đủ mọi số liệu, agent đọc tất cả trong **một** tiến trình và gửi **một** gói.
- Ở chế độ `groups`, server xin từng nhóm theo lịch riêng (agent chỉ đọc và gửi nhóm được xin):

  | Nhóm | Dữ liệu | Khi nào thu |
  |---|---|---|
  | Đổi liên tục (`f`) | % CPU, RAM tổng/đang dùng, uptime | Khi kết nối, rồi mỗi `metricsMinutes` phút (mặc định 10) |
  | Đổi chậm (`w`) | Ổ đĩa, chờ khởi động lại, tường lửa Linux | Khi kết nối nếu chưa có dữ liệu, rồi mỗi ngày sau `slowAt` (mặc định 13:30) |
  | Tĩnh (`s`) | Tên CPU, số nhân/luồng, card màn hình, màn hình, loại máy, BitLocker | Khi kết nối nếu chưa có dữ liệu, rồi mỗi tuần 2 lần vào `staticDays` (mặc định thứ Hai và thứ Năm) sau `staticAt` (mặc định 14:00) |

  Giờ tính theo `utcOffsetMinutes` (mặc định UTC+7). **Rải lịch:** mỗi máy bị lệch một khoảng cố định riêng (hash của id máy) trong `spreadMinutes` phút (mặc định 60) sau mốc `slowAt` / `staticAt`, nên các máy không chạy cùng một lúc. Nhóm `f` cũng được rải: sau khi máy kết nối, lần xin `f` kế tiếp bị dời theo hash của máy (2 đến 10 phút) nên sau khi restart MeshCentral các máy không còn cùng một pha. **Hạn chót:** quá `collectUntil` (mặc định 16:00) thì không xin nhóm đổi chậm / tĩnh nữa, máy đã có dữ liệu thì để hôm sau (khối văn phòng hết giờ 16:30), còn máy chưa có dữ liệu nhóm đó vẫn được thu. **Lùi lịch:** nhóm `w` / `s` mà agent chưa trả lời hoặc báo lỗi sẽ được xin lại sau 5 phút, rồi 30 phút, 2 giờ, và cuối cùng cách 24 giờ (trước đây thử lại mỗi 5 phút mãi mãi). Khi máy kết nối, server chỉ xin thêm nhóm `w` / `s` nếu máy đang thiếu dữ liệu đó. **Defender** không còn do agent đọc: server lấy từ bản ghi node của MeshCentral (`defender`, `av`), nên chỉ tính cho máy có bản ghi đó. Agent chạy **từng nhóm bằng một tiến trình riêng** (lần lượt liên tục → đổi chậm → tĩnh) và gửi ngay khi xong; nhóm lỗi hoặc quá 45 giây (Windows) / 20 giây (Linux) thì agent gửi thông báo lỗi để server ghi lại (xem `err`, `miss`, `resets` trong trang chẩn đoán). Nếu một lượt đọc kẹt quá 100 giây mà hẹn giờ không chạy, agent tự reset và báo `reset` (đếm ở `resets`); `miss.f` là số lần xin nhóm f liên tiếp mà máy chưa trả lời. Server chỉ ghi đè các trường của nhóm vừa nhận, nhóm khác giữ nguyên và mỗi nhóm có mốc thời gian riêng. Số liệu nhóm liên tục coi là cũ sau 30 phút (3 chu kỳ); nhóm đổi chậm coi là cũ sau 36 giờ.
- Windows đọc qua PowerShell (CIM), Linux đọc `/proc`, `df` và `/sys` (số nhân vật lý lấy từ `/sys/devices/system/cpu/*/topology`, số luồng từ `nproc`). macOS chưa hỗ trợ.
- Chỉ đọc số liệu tổng quát; không đọc tiến trình, tệp hay dữ liệu người dùng.
- Số liệu lưu ở `itdashboard-metrics.json` trong thư mục dữ liệu của MeshCentral (giữ tối đa 400 ngày kể từ lần nhận cuối). Máy offline vẫn hiện thông tin gần nhất (CPU, card màn hình, màn hình, loại máy, ổ đĩa...). Dữ liệu tĩnh và đổi chậm chỉ bị thay khi agent đọc được giá trị hợp lệ mới: đọc lỗi hoặc kết quả rỗng thì giữ giá trị cũ (riêng danh sách màn hình, agent báo rõ là rỗng thì xóa; trạng thái Defender/tường lửa được cập nhật theo lần đọc mới).
- Module cũng đọc: BitLocker ổ C: (không có trên Windows Home) và trạng thái chờ khởi động lại (Windows; Linux Debian/Ubuntu/Mint). Trạng thái Windows Defender (bảo vệ thời gian thực, tuổi mẫu virus, chế độ chạy) lấy từ bản ghi node của MeshCentral.
- Nhóm **Sức khỏe máy** cảnh báo khi: ổ đĩa còn dưới 15% hoặc dưới 10 GB; RAM dùng từ 90%; chờ khởi động lại; chạy liên tục từ 30 ngày; Defender (khi là phần mềm diệt virus chính) tắt bảo vệ thời gian thực hoặc mẫu virus cũ từ 7 ngày. Chỉ xét máy đang online có số liệu mới (nhóm liên tục: RAM, chạy liên tục; nhóm đổi chậm: ổ đĩa, chờ khởi động lại, Defender).
- BitLocker chỉ hiển thị và lọc (không tính là cảnh báo) vì nhiều đơn vị không bắt buộc mã hóa ổ đĩa.
- Chưa kiểm tra: bản vá cụ thể (KB), EDR của bên thứ ba, phần mềm cài đặt.
- Máy đang online mà ô Tải CPU / Uptime hiện "—" (số liệu liên tục quá 30 phút): rê chuột vào ô đó để xem mốc nhận gần nhất của từng nhóm, lỗi gần nhất (nếu agent có báo) và core agent; core khác với đa số máy đang báo số liệu thường nghĩa là agent chưa nạp module bản mới.
- Chẩn đoán: `/pluginadmin.ashx?pin=itdashboard&debug=1` (admin toàn quyền) có `requestsSent` / `reportsReceived` / `reportErrors`; mỗi thiết bị có `metrics` (kèm mốc thời gian từng nhóm `tf` liên tục, `tw` đổi chậm, `ts` tĩnh), `err` (nhóm nào lần cuối bị lỗi / quá hạn và lúc nào) và `record.agent.core` (bản core agent đang chạy; số này đổi mỗi khi module plugin hoặc MeshCentral đổi và chỉ cập nhật khi agent kết nối lại). Nếu `requestsSent` tăng mà `reportsReceived` luôn bằng 0 thì agent chưa nạp module hoặc chạy lỗi.
- Tắt tính năng: đặt `"metricsMinutes": 0`.

## Card màn hình (GPU)
Module trên agent đọc tên card màn hình và VRAM: Windows lấy tên từ `Win32_VideoController` và VRAM 64 bit từ registry của driver (WMI `AdapterRAM` chỉ tối đa 4 GB nên chỉ dùng làm dự phòng); Linux lấy tên từ `lspci`, VRAM từ `nvidia-smi` (NVIDIA) hoặc sysfs (AMD, khi máy chỉ có một card AMD). Card Intel dùng bộ nhớ chia sẻ nên VRAM chỉ mang tính tham khảo. Cột "Card màn hình" tìm kiếm và sắp xếp được. Dữ liệu đi từ agent về server (`itdashboard.js`, trường `g`) rồi mới tới giao diện, nên cần cập nhật **cả** server lẫn `modules_meshcore/itdashboard.js` và restart MeshCentral.

## Loại máy (Desktop / Laptop)
Module agent xác định loại máy và hiện ngay dưới trạng thái trong bảng thiết bị (Laptop, Desktop hoặc Máy ảo; không xác định được thì để trống). Windows đọc `Win32_SystemEnclosure` (ChassisTypes theo SMBIOS), `Win32_ComputerSystem` (PCSystemType, hãng/model để nhận máy ảo) và `Win32_Battery`; Linux đọc `/sys/class/dmi/id/chassis_type`, `/sys/class/power_supply/BAT*` và cờ hypervisor. Khi khung máy khai báo "Khác / Không rõ" thì có pin được tính là Laptop. Một số máy khai báo sai chassis trong BIOS nên có thể sai lệch. Ô tìm kiếm tìm được theo "laptop", "desktop", "máy ảo"; CSV có thêm cột "Loại máy". Cần cập nhật **cả** server và `modules_meshcore/itdashboard.js`, rồi restart MeshCentral.

## Tường lửa Linux
Module agent (chạy bằng root) kiểm tra theo thứ tự: `ufw` đang `active`; `firewalld` đang `running`; `iptables` có chính sách hoặc luật `DROP`/`REJECT` ở chain INPUT; `nftables` có chain `hook input` với chính sách hoặc luật `drop`/`reject`. Có một trong các loại trên thì cột Bảo mật hiện *Tường lửa: <tên>*; không có thì hiện **Lưu ý: chưa bật tường lửa** và máy được liệt kê ở mức *Lưu ý* trong khối "Cần xử lý" (không tính là Cảnh báo, không vào nhóm "Sức khỏe máy"). Chỉ có luật ACCEPT, hoặc luật do fail2ban/docker thêm thì không tính là đang bật tường lửa. Agent không chạy bằng root thì không đọc được và hiện "Không áp dụng". Đây là kiểm tra heuristic: máy dùng tường lửa theo cách khác (ví dụ lọc ở thiết bị mạng) vẫn có thể hiện "chưa bật".

## Bảng danh sách thiết bị
Chọn số dòng mỗi trang (10, 20, 50, 100 hoặc Tất cả) ở dưới bảng; lựa chọn được nhớ theo trình duyệt. Khi in PDF luôn in tất cả các dòng đang lọc.
Bảng luôn vừa chiều ngang, không có thanh cuộn ngang. Màn hình hẹp (dưới 1280 / 1160 / 1060 / 820 px) tự ẩn bớt cột phụ (Uptime, rồi Card màn hình, rồi Hệ điều hành và CPU, rồi Nhóm, IP và Ổ hệ thống). Khi in PDF các cột đều hiện đủ; hàng KPI luôn in ở dạng đầy đủ (không in dạng thu gọn) và bảng thiết bị nối tiếp ngay sau khối trước (không ép sang trang mới, tránh trang trống).

- **STT**: số thứ tự theo thứ tự đang hiển thị (tiếp nối giữa các trang), không sắp xếp theo cột này.
- **CPU**: tên bộ vi xử lý kèm số nhân / số luồng (cột "Tải CPU" bên cạnh là % đang dùng). Tên CPU do module agent đọc (Windows: `Win32_Processor`; Linux: `/proc/cpuinfo` và `nproc`) nên máy nào chưa nạp module mới sẽ hiện "—" cho đến chu kỳ thu thập kế tiếp sau khi cập nhật plugin, restart MeshCentral và agent kết nối lại. Ô tìm kiếm cũng tìm theo tên CPU.
- Cột **Thời gian** đã bỏ; thời lượng offline hiện ngay dưới trạng thái của máy (rê chuột vào để xem "Offline từ ...").
- Thứ tự cột: STT, Trạng thái, Tên máy, Nhóm, Hệ điều hành, CPU, Card màn hình, IP, Tải CPU, RAM, Ổ hệ thống, Uptime, Bảo mật. Hàng tiêu đề căn giữa, có nền màu; bấm vào tiêu đề để sắp xếp.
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
  "itdashboard": { "offlineDays": 7, "sampleMinutes": 5, "keepDays": 7, "metricsMinutes": 10, "collectMode": "groups", "slowAt": "13:30", "staticAt": "14:00", "staticDays": [1, 4], "spreadMinutes": 60, "collectUntil": "16:00" } } }
```
- `offlineDays`: ngưỡng coi là "offline lâu" (mặc định 7)
- `sampleMinutes`: chu kỳ ghi mẫu cho biểu đồ (mặc định 5)
- `keepDays`: số ngày giữ lịch sử (mặc định 7)
- `workHours` (mặc định `"08:00-17:00"`), `workDays` (0 = Chủ nhật ... 6 = Thứ bảy; mặc định `[1,2,3,4,5,6]`, tức thứ Hai đến thứ Bảy), `utcOffsetMinutes` (mặc định 420 = UTC+7): giờ làm việc dùng cho biểu đồ (vùng xám và mục "Thấp nhất")
- `restartGraceMinutes` (15). Các tùy chọn `alwaysOnMinutes`, `officeOfflineMinutes`, `endGraceMinutes`, `alwaysOnTags` không còn tác dụng.
- `metricsMinutes`: chu kỳ (phút) lấy nhóm **đổi liên tục** (CPU %, RAM, uptime) từ agent (mặc định 10, đặt 0 để tắt toàn bộ việc thu thập từ agent)
- `collectMode`: `"groups"` (mặc định từ v1.0.46) hoặc `"single"` (như v1.0.37, một script đủ mọi số liệu mỗi chu kỳ; `slowAt`/`staticAt`/`staticDays`/`spreadMinutes` chỉ có tác dụng ở chế độ `groups`). **Nếu config.json của MeshCentral đang ghi `"collectMode": "single"` thì phải đổi thành `"groups"` hoặc xóa dòng đó.**
- `slowAt` (mặc định `"13:30"`): giờ hằng ngày thu nhóm **đổi chậm** (ổ đĩa, chờ khởi động lại, tường lửa Linux). `staticAt` (mặc định `"14:00"`) và `staticDays` (mặc định `[1, 4]` = thứ Hai và thứ Năm; 0 = Chủ nhật): giờ và các ngày trong tuần thu nhóm **tĩnh** (CPU, card màn hình, màn hình, loại máy, BitLocker). Định dạng `HH:MM`, theo `utcOffsetMinutes`. Cả hai nhóm còn được thu khi máy kết nối mà chưa có dữ liệu
- `spreadMinutes` (mặc định 60, 0 = không rải): khoảng lệch tối đa, theo từng máy, sau mốc `slowAt` / `staticAt`
- `collectUntil` (mặc định `"16:00"`): quá giờ này không xin nhóm đổi chậm / tĩnh nữa; máy đã có dữ liệu thì để hôm sau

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
