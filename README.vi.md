<p align="center"><a href="README.md">English</a> · <b>Tiếng Việt</b></p>

# Outis

**Nhiều trình duyệt tách biệt trên một máy tính, và AI dùng chúng thay bạn.**

<p align="center">
  <a href="docs/media/outis-intro-vi.mp4"><img src="docs/media/outis-intro-vi.jpg" width="820" alt="Xem video giới thiệu Outis: năm tài khoản chạy cùng một workflow"></a><br>
  <sub>Xem video giới thiệu (2:16): trình duyệt riêng, năm tài khoản cùng lúc, đăng nhập bằng kho mật khẩu, đăng bài lên năm trang</sub>
</p>

**[Cài đặt](#cài-đặt)** · **[Các bước đầu tiên](#các-bước-đầu-tiên)** · **[Nhờ AI làm gì](#nhờ-ai-làm-gì)** ·
**[Lỗi thường gặp](#lỗi-thường-gặp)** · **[Dành cho lập trình viên](#dành-cho-lập-trình-viên)**

## Bạn làm được gì với Outis

- **Tách riêng từng tài khoản.** Mỗi *profile* là một trình duyệt riêng, có đăng nhập, lịch sử, ngôn ngữ và múi giờ
  riêng. Tài khoản công việc và cá nhân, hay nhiều cửa hàng, không bao giờ lẫn vào nhau.
- **Cho mỗi profile một địa chỉ mạng riêng.** Thêm proxy một lần rồi chọn profile nào dùng proxy đó.
- **Để AI thao tác thay bạn.** Kết nối Claude, Codex, Gemini, Cursor và các ứng dụng khác, rồi nhờ bằng lời bình thường.
  AI tự mở profile, đọc trang, bấm và gõ.
- **Dạy một lần, chạy lại bất cứ lúc nào.** Lưu việc AI vừa làm thành *workflow* rồi chạy lại trên profile nào cũng được.
- **Đăng nhập mà không lộ mật khẩu.** Mật khẩu và mã 2FA nằm trong kho mã hoá trên máy bạn. AI đăng nhập được bằng
  chúng nhưng không bao giờ nhìn thấy chúng.

Outis miễn phí và mã nguồn mở. Profile và mật khẩu nằm trên máy của bạn.

## Cài đặt

Tải file hợp với máy của bạn ở **[trang Releases](https://github.com/zack-the-worker/outis/releases)**:

| Máy của bạn | File cần tải |
|---|---|
| Mac dùng chip Apple (M1 trở lên) | `.dmg` |
| Windows 10 hoặc 11 | file cài đặt `.exe` |
| Linux | `.deb`, `.rpm` hoặc `.AppImage` |

Mac dùng chip Intel chưa được hỗ trợ.

### Trên máy Mac

1. Mở file `.dmg` rồi kéo **Outis** vào **Applications**.
2. Mở ứng dụng **Terminal** (bấm `⌘ Space`, gõ `Terminal`, bấm Return), dán dòng này vào rồi bấm Return:

   ```bash
   xattr -dr com.apple.quarantine /Applications/Outis.app
   ```

3. Mở Outis từ Applications.

**Vì sao cần bước 2?** Outis chưa đăng ký với Apple (việc đó cần tài khoản nhà phát triển trả phí), nên macOS chặn lại
hoặc báo ứng dụng "is damaged and can't be opened" (bị hỏng). Dòng lệnh trên báo cho macOS biết bạn tin riêng ứng dụng
này. Chỉ dùng nó với bản tải từ trang Releases ở trên. Nếu macOS chỉ báo không mở được Outis, bạn có thể vào **System
Settings → Privacy & Security** (Cài đặt hệ thống → Quyền riêng tư & Bảo mật) rồi bấm **Open Anyway** (Vẫn mở).

### Trên Windows

Chạy file cài đặt. Nếu Windows hiện "Windows protected your PC", bấm **More info** rồi **Run anyway**. Windows hỏi như
vậy vì bộ cài chưa có chữ ký.

## Các bước đầu tiên

**1. Chờ tải xong trình duyệt.** Lần mở đầu tiên, Outis tự tải trình duyệt mà nó dùng (khoảng 140 MB). Thanh phía trên
cho thấy tiến độ. Tải xong thì mở được profile.

**2. Kết nối ứng dụng AI. Đừng bỏ qua bước này.** Thiếu nó, AI không thấy và không dùng được Outis.

1. Bấm **Cài MCP & Skill** ở góc dưới bên trái.
2. Bấm **Cài** cạnh ứng dụng bạn dùng: Claude, Codex, Gemini, Cursor, VS Code và các ứng dụng khác.
3. Thoát hẳn ứng dụng AI đó rồi mở lại.

*MCP* là kết nối cho phép AI điều khiển Outis; *skill* là bản hướng dẫn dạy AI cách dùng. Outis sẽ nhắc cho tới khi có
một ứng dụng AI cài đủ cả hai. Riêng **Claude Desktop** phải thêm skill bằng tay: bấm **Tải skill (.zip)**, rồi tải file
đó lên ở mục **Skills** trong Settings của Claude.

**3. Tạo profile.** Bấm **Profile mới** và đặt tên tuỳ ý, ví dụ `Cửa hàng Mỹ 01`. Sau này bạn đổi tên được trong menu của
profile, đăng nhập vẫn giữ nguyên. Bấm **Mở** rồi đăng nhập tài khoản như trên trình duyệt bình thường.

## Nhờ AI làm gì

Gõ vào ứng dụng AI, bằng lời của bạn:

- "Dùng Outis mở profile Cửa hàng Mỹ 01 và xem có tin nhắn mới không."
- "Dùng Outis tra giá sản phẩm này trên ba trang web rồi lập thành bảng."
- "Đăng nội dung này bằng profile Cửa hàng Mỹ 01, rồi lưu các bước thành workflow."
- "Chạy workflow đó trên Cửa hàng Mỹ 01, Cửa hàng Mỹ 02 và Cửa hàng Mỹ 03."

Nếu bạn không nêu tên profile, AI dùng một profile tạm và xoá nó sau khi xong.

Trang web có thể chứa nội dung được viết ra để lừa AI. Hãy để mắt tới việc nó làm, và đừng cho nó dùng profile chứa tài
khoản ngân hàng hay email chính của bạn.

## Lỗi thường gặp

| Bạn thấy | Cách xử lý |
|---|---|
| Mac: "Outis is damaged" hoặc "cannot be opened" | Làm bước 2 ở phần [Trên máy Mac](#trên-máy-mac) |
| Vừa cài xong, profile không mở được | Trình duyệt còn đang tải: chờ thanh phía trên chạy xong |
| AI nói không có công cụ Outis | Bấm **Cài MCP & Skill**, rồi thoát hẳn ứng dụng AI và mở lại |
| **Cần cập nhật** cạnh một ứng dụng AI | Bấm **Cập nhật** rồi khởi động lại ứng dụng đó. Việc này bình thường sau khi cập nhật Outis |
| Trang web vẫn đòi captcha hoặc mã xác nhận | Tự làm trong cửa sổ của profile, rồi bảo AI tiếp tục |
| Mở quá nhiều profile hoặc thiếu bộ nhớ | Đóng bớt profile không dùng |

Để cập nhật Outis, tải bản mới và cài đè lên bản cũ; Outis không tự cập nhật. Profile của bạn vẫn còn. Vẫn chưa được?
[Tạo issue](https://github.com/zack-the-worker/outis/issues), đừng kèm mật khẩu hay dữ liệu riêng tư.

## Sử dụng có trách nhiệm

Outis được làm ra để kiểm thử trang của chính bạn, tự động hoá tài khoản của chính bạn, nghiên cứu và bảo vệ quyền
riêng tư. Nhiều nền tảng cấm dùng nhiều tài khoản, truy cập tự động hoặc né hệ thống chống gian lận trong điều khoản của
họ; bạn tự chịu trách nhiệm tuân thủ các điều khoản đó và pháp luật hiện hành. Không dùng Outis để gian lận, spam, dò mật
khẩu hay truy cập trái phép.

Không công cụ nào khiến bạn vô hình: trang web vẫn có thể liên kết các profile hoặc nhận ra thao tác tự động. Xem
[các giới hạn đã đo (tiếng Anh)](docs/technical-guide.md#limitations).

## Dành cho lập trình viên

Các tài liệu này viết bằng tiếng Anh.

| | |
|---|---|
| [Hướng dẫn kỹ thuật](docs/technical-guide.md) | Chạy từ source, build app, cấu hình, Local API, tool MCP, workflow, giới hạn |
| [Đóng góp](CONTRIBUTING.md) · [Bảo mật](SECURITY.md) | Cách gửi thay đổi hoặc báo lỗ hổng |
| [Thiết kế credentials](docs/credentials.md) · [Nhật ký kỹ thuật](docs/engineering-notes.md) | Kho mật khẩu hoạt động ra sao; các quyết định và số đo |

## Giấy phép

Outis phát hành theo [giấy phép MIT](LICENSE).
